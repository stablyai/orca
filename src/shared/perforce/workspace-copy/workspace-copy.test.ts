import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createFakeCopyHost } from './__fixtures__/fake-copy-host'
import { depotContent, FakePerforceServer } from './__fixtures__/fake-perforce-server'
import { writeRev } from './__fixtures__/fake-perforce-files'
import { createWorkspaceCopy } from './workspace-copy-create'
import { listWorkspaceCopies } from './workspace-copy-list'
import { withSourceLock } from './workspace-copy-lock'
import { previewWorkspaceCopyRemoval } from './workspace-copy-removal-preview'
import { removeWorkspaceCopy } from './workspace-copy-remove'
import { resetBlockCloningProbeCacheForTests } from './workspace-copy-readiness'

const STREAM = '//s/main'
const FILES = {
  'a.txt': 3,
  'sub/b.txt': 1,
  'Game/Assets/x.cs': 2,
  'Game/ProjectSettings/ProjectVersion.txt': 1,
  'Game/Temp/tracked.txt': 1
}

let base: string
let ws: string
let server: FakePerforceServer

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text)
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'p4copy-'))
  ws = join(base, 'ws')
  server = new FakePerforceServer()
  server.addStream(STREAM, FILES)
  server.addSyncedClient('src', ws, STREAM)
  await put(join(ws, 'p4config.txt'), 'P4PORT=srv:1666\nP4CLIENT=src\n')
  await put(join(ws, 'Game', 'Library', 'ArtifactDB-lock'), 'lock')
  await put(join(ws, 'Game', 'Library', 'big.asset'), 'imported')
  await put(join(ws, 'Game', 'Temp', 'scratch.tmp'), 'editor temp')
  await put(
    join(ws, 'Game', 'UserSettings', 'EditorUserSettings.asset'),
    'EditorUserSettings:\n  m_ConfigSettings:\n    vcPerforceWorkspace:\n      value: 1a2b\n      flags: 0\n    vcPerforceServer:\n      value: 3c\n'
  )
  await put(
    join(ws, 'Game', 'ProjectSettings', 'VersionControlSettings.asset'),
    'VersionControlSettings:\n  m_Mode: Perforce\n'
  )
  await put(
    join(ws, '.idea', '.idea.Game', '.idea', 'workspace.xml'),
    `<option name="client" value="src" /><option name="root" value="${ws}" />`
  )
})

afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

describe('createWorkspaceCopy (same stream)', () => {
  it('copies the workspace, gives it its own client and adopts the have-list without downloading', async () => {
    const source = server.client('src')
    source?.opened.set('a.txt', { rel: 'a.txt', action: 'edit' })
    source?.opened.set('new.txt', { rel: 'new.txt', action: 'add' })
    await writeFile(join(ws, 'a.txt'), 'my unsubmitted edit')
    await writeFile(join(ws, 'new.txt'), 'brand new')
    await writeFile(join(ws, 'sub', 'b.txt'), 'edited without p4 edit')
    const host = createFakeCopyHost(server, base)
    const phases: string[] = []

    const result = await createWorkspaceCopy(
      host,
      ws,
      { name: 'one', stream: { kind: 'same-stream' } },
      (p) => phases.push(p.phase)
    )

    const copyRoot = join(base, 'ws.wt', 'one')
    expect(result.copyRoot).toBe(copyRoot)
    expect(result.client).toBe('src_wt_one')
    expect(result.mode).toBe('same-stream')
    expect(server.client('src_wt_one')).toMatchObject({
      root: copyRoot,
      stream: STREAM
    })
    expect(server.haveOf('src_wt_one')).toEqual(server.haveOf('src'))
    // Open files go back to the depot version; adds are not carried over.
    expect(await readFile(join(copyRoot, 'a.txt'), 'utf8')).toBe(depotContent('a.txt', 3))
    expect(existsSync(join(copyRoot, 'new.txt'))).toBe(false)
    expect(await readFile(join(copyRoot, 'sub', 'b.txt'), 'utf8')).toBe(
      depotContent('sub/b.txt', 1)
    )
    expect(await readFile(join(ws, 'a.txt'), 'utf8')).toBe('my unsubmitted edit')
    // Editor runtime state stays behind; tracked files under it come back from the depot.
    expect(existsSync(join(copyRoot, 'Game', 'Library', 'ArtifactDB-lock'))).toBe(false)
    expect(existsSync(join(copyRoot, 'Game', 'Library', 'big.asset'))).toBe(true)
    expect(existsSync(join(copyRoot, 'Game', 'Temp', 'scratch.tmp'))).toBe(false)
    expect(existsSync(join(copyRoot, 'Game', 'Temp', 'tracked.txt'))).toBe(true)
    expect(result.trackedInSkippedFolders).toBe(1)
    // The copy names its own client; the source is untouched.
    expect(await readFile(join(copyRoot, 'p4config.txt'), 'utf8')).toBe(
      'P4PORT=srv:1666\nP4CLIENT=src_wt_one\n'
    )
    expect(await readFile(join(ws, 'p4config.txt'), 'utf8')).toContain('P4CLIENT=src\n')
    const unity = await readFile(
      join(copyRoot, 'Game', 'UserSettings', 'EditorUserSettings.asset'),
      'utf8'
    )
    expect(unity).not.toContain('vcPerforceWorkspace')
    expect(unity).toContain('vcPerforceServer')
    const rider = await readFile(
      join(copyRoot, '.idea', '.idea.Game', '.idea', 'workspace.xml'),
      'utf8'
    )
    expect(rider).toBe(
      `<option name="client" value="src_wt_one" /><option name="root" value="${copyRoot}" />`
    )
    expect(result.unityProjects).toEqual(['Game'])
    expect(result.unityVersionControlBinding).toContain('"src_wt_one"')
    expect(result.openFilesRestored).toBe(2)
    expect(result.addsRemoved).toBe(1)
    const marker = JSON.parse(await readFile(join(base, 'ws.wt', 'one.p4-worktree.json'), 'utf8'))
    expect(marker).toMatchObject({
      schema: 1,
      client: 'src_wt_one',
      createdBy: 'orca'
    })
    // Only what Orca and an agent in the copy use; nothing a particular outside script needs.
    expect(Object.keys(marker).sort()).toEqual([
      'client',
      'copyRoot',
      'created',
      'createdBy',
      'handBack',
      'mode',
      'name',
      'schema',
      'source',
      'stream',
      'unityVersionControlBinding',
      'updated'
    ])
    expect(phases).toContain('copying')
    expect(phases).not.toContain('rolling-back')
    // The flush adopts the source's have-list: nothing is synced from the depot.
    expect(server.calls).toContainEqual(['-q', '-c', 'src_wt_one', 'flush', '//src_wt_one/...@src'])
  })

  it('rolls back the client and folder when a step fails', async () => {
    const host = createFakeCopyHost(server, base)
    server.failWhen = (args) => args.includes('flush')

    await expect(createWorkspaceCopy(host, ws, { name: 'two' })).rejects.toThrow(
      /Everything it created was removed/
    )

    expect(server.client('src_wt_two')).toBeUndefined()
    expect(existsSync(join(base, 'ws.wt', 'two'))).toBe(false)
    expect(existsSync(join(base, 'ws.wt', 'two.p4-worktree.json'))).toBe(false)
  })

  it('refuses a name that is taken, before changing anything', async () => {
    const host = createFakeCopyHost(server, base)
    await createWorkspaceCopy(host, ws, { name: 'one' })
    const calls = host.copyCalls.length

    await expect(createWorkspaceCopy(host, ws, { name: 'one' })).rejects.toThrow(/already exists/)
    expect(host.copyCalls.length).toBe(calls)
  })

  it('refuses when the client does not come from a P4CONFIG file', async () => {
    await rm(join(ws, 'p4config.txt'))
    const host = createFakeCopyHost(server, base)

    await expect(createWorkspaceCopy(host, ws, { name: 'one' })).rejects.toThrow(/P4CONFIG/)
    expect(existsSync(join(base, 'ws.wt', 'one'))).toBe(false)
  })

  it('puts back a file the source synced away and back while the tree copy ran', async () => {
    const host = createFakeCopyHost(server, base)
    const copyTree = host.copyTree
    const source = server.client('src')
    if (!source) {
      throw new Error('no source client')
    }
    host.copyTree = async (from, to, exclusions) => {
      // p4 sync a.txt#4 lands before the copier reaches it; p4 sync a.txt#3 lands after, so later.
      source.have.set('a.txt', { rel: 'a.txt', rev: 4 })
      writeRev(source, 'a.txt', 4)
      const copied = await copyTree(from, to, exclusions)
      source.have.set('a.txt', { rel: 'a.txt', rev: 3 })
      writeRev(source, 'a.txt', 3)
      const later = new Date('2100-01-01T00:00:00Z')
      await utimes(join(ws, 'a.txt'), later, later)
      return copied
    }

    const result = await createWorkspaceCopy(host, ws, {
      name: 'one',
      stream: { kind: 'same-stream' }
    })

    expect(await readFile(join(result.copyRoot, 'a.txt'), 'utf8')).toBe(depotContent('a.txt', 3))
    expect(result.changedDuringCopy).toBe(1)
  })

  it('puts back a file the source synced away and back before the copier reached it', async () => {
    const host = createFakeCopyHost(server, base)
    const copyTree = host.copyTree
    const original = await readFile(join(ws, 'a.txt'), 'utf8')
    host.copyTree = async (from, to, exclusions) => {
      // p4 sync a.txt#none lands before the copier reaches it; p4 sync a.txt#3 after it finished.
      await rm(join(ws, 'a.txt'))
      const copied = await copyTree(from, to, exclusions)
      await writeFile(join(ws, 'a.txt'), original)
      return copied
    }

    const result = await createWorkspaceCopy(host, ws, {
      name: 'one',
      stream: { kind: 'same-stream' }
    })

    expect(await readFile(join(result.copyRoot, 'a.txt'), 'utf8')).toBe(depotContent('a.txt', 3))
    expect(result.changedDuringCopy).toBe(1)
  })

  it('refuses a drive that does not block-clone', async () => {
    resetBlockCloningProbeCacheForTests()
    const host = createFakeCopyHost(server, base, { blockClones: false })

    await expect(createWorkspaceCopy(host, ws, { name: 'one' })).rejects.toThrow(
      /does not block-clone/
    )
    expect(server.client('src_wt_one')).toBeUndefined()
    resetBlockCloningProbeCacheForTests()
  })
})

describe('createWorkspaceCopy (other streams)', () => {
  it('puts each copy on a stream of its own under the workspace stream by default', async () => {
    const host = createFakeCopyHost(server, base)
    server.addStream(STREAM, { ...FILES, 'a.txt': 4 })

    const result = await createWorkspaceCopy(host, ws, { name: 'kid' })

    expect(result).toMatchObject({ mode: 'child', stream: `${STREAM}_wt_kid` })
    expect(server.streams.has(`${STREAM}_wt_kid`)).toBe(true)
    expect(server.client('src_wt_kid')?.stream).toBe(`${STREAM}_wt_kid`)
    // Branched at the parent's latest change: the file submitted since the source synced is fetched.
    expect(await readFile(join(base, 'ws.wt', 'kid', 'a.txt'), 'utf8')).toBe(
      depotContent('a.txt', 4)
    )
    expect(server.calls).toContainEqual(['-q', '-c', 'src_wt_kid', 'flush', '//src_wt_kid/...'])
  })

  it('branches from another parent stream when asked', async () => {
    server.addStream('//s/dev', { ...FILES, 'dev-only.txt': 1 }, STREAM)
    const host = createFakeCopyHost(server, base)

    const result = await createWorkspaceCopy(host, ws, {
      name: 'feat',
      stream: { kind: 'child', parent: '//s/dev' }
    })

    expect(result).toMatchObject({ mode: 'child', stream: '//s/dev_wt_feat' })
    expect(existsSync(join(base, 'ws.wt', 'feat', 'dev-only.txt'))).toBe(true)
    const marker = JSON.parse(await readFile(join(base, 'ws.wt', 'feat.p4-worktree.json'), 'utf8'))
    expect(marker.handBack).toContain('brings the work into //s/dev with Copy Up')
  })

  it('fetches only the files that differ when the copy goes on another stream', async () => {
    server.addStream('//s/dev', { ...FILES, 'a.txt': 7, 'dev-only.txt': 1 }, STREAM)
    const host = createFakeCopyHost(server, base)

    const result = await createWorkspaceCopy(host, ws, {
      name: 'dev',
      stream: { kind: 'stream', stream: '//s/dev' }
    })

    const copyRoot = join(base, 'ws.wt', 'dev')
    expect(result.mode).toBe('other-stream')
    expect(result.alignedFiles).toBe(2)
    expect(await readFile(join(copyRoot, 'a.txt'), 'utf8')).toBe(depotContent('a.txt', 7))
    expect(await readFile(join(copyRoot, 'dev-only.txt'), 'utf8')).toBe(
      depotContent('dev-only.txt', 1)
    )
  })
})

describe('createWorkspaceCopy readiness', () => {
  it('resolves a workspace whose path has an apostrophe in it', async () => {
    const quoted = join(base, "O'Connor", 'ws')
    server.addSyncedClient('quoted', quoted, STREAM)
    await put(join(quoted, 'p4config.txt'), 'P4PORT=srv:1666\nP4CLIENT=quoted\n')

    const result = await createWorkspaceCopy(createFakeCopyHost(server, base), quoted, {
      name: 'one',
      stream: { kind: 'same-stream' }
    })

    expect(result.source.root).toBe(quoted)
  })

  it('refuses a workspace whose P4CONFIG sits below its root, before copying anything', async () => {
    await rm(join(ws, 'p4config.txt'))
    await put(join(ws, 'Game', 'p4config.txt'), 'P4PORT=srv:1666\nP4CLIENT=src\n')
    const host = createFakeCopyHost(server, base)

    await expect(createWorkspaceCopy(host, join(ws, 'Game'), { name: 'one' })).rejects.toThrow(
      'below the workspace root'
    )
    expect(existsSync(join(base, 'ws.wt', 'one'))).toBe(false)
  })
})

describe('listWorkspaceCopies', () => {
  it('joins markers on disk with the server clients and flags leftovers', async () => {
    const host = createFakeCopyHost(server, base)
    await createWorkspaceCopy(host, ws, { name: 'one' })
    server.addSyncedClient('src_wt_ghost', join(base, 'ws.wt', 'ghost'), STREAM)
    await rm(join(base, 'ws.wt', 'ghost'), { recursive: true })

    const listed = await listWorkspaceCopies(host, ws)

    expect(listed.serverChecked).toBe(true)
    expect(
      listed.copies.map((c) => [c.name, c.clientExists, c.folderExists, c.markerExists])
    ).toEqual([
      ['ghost', true, false, false],
      ['one', true, true, true]
    ])
  })

  it('leaves a moved-aside folder alone while a removal holds the workspace', async () => {
    const host = createFakeCopyHost(server, base)
    await createWorkspaceCopy(host, ws, { name: 'one' })
    const { source } = await listWorkspaceCopies(host, ws, { checkServer: false })
    const aside = join(base, 'ws.wt', '.removing-one-0a1b2c3d')
    await mkdir(aside, { recursive: true })

    await withSourceLock(source.root, () => listWorkspaceCopies(host, ws, { checkServer: false }))

    expect(existsSync(aside)).toBe(true)
  })
})

describe('removeWorkspaceCopy', () => {
  it('previews what will happen and refuses open files until the user opts in', async () => {
    const host = createFakeCopyHost(server, base)
    await createWorkspaceCopy(host, ws, { name: 'one' })
    server.client('src_wt_one')?.opened.set('a.txt', { rel: 'a.txt', action: 'edit' })
    server.addPending('src_wt_one', 'work in progress')

    const preview = await previewWorkspaceCopyRemoval(host, ws, 'one')
    expect(preview).toMatchObject({
      client: 'src_wt_one',
      clientExists: true,
      folderExists: true,
      openFiles: { count: 1, sample: ['a.txt'] },
      blockers: { openFiles: true, shelves: false }
    })
    expect(preview.pendingChanges).toEqual([
      expect.objectContaining({
        description: 'work in progress',
        shelvedFiles: 0
      })
    ])

    await expect(removeWorkspaceCopy(host, ws, 'one')).rejects.toThrow(/1 file\(s\) are open/)
    expect(server.client('src_wt_one')).toBeDefined()
    expect(existsSync(join(base, 'ws.wt', 'one'))).toBe(true)

    const removed = await removeWorkspaceCopy(
      host,
      ws,
      'one',
      { revertOpenFiles: true },
      { awaitFolderDeletion: true }
    )
    expect(removed).toMatchObject({
      clientDeleted: true,
      folderDeleted: true,
      revertedFiles: 1
    })
    expect(server.client('src_wt_one')).toBeUndefined()
    expect(existsSync(join(base, 'ws.wt', 'one'))).toBe(false)
    expect(existsSync(join(base, 'ws.wt', 'one.p4-worktree.json'))).toBe(false)
    expect(existsSync(join(ws, 'a.txt'))).toBe(true)
  })

  it('refuses removal when the client lookup fails instead of treating the client as gone', async () => {
    const host = createFakeCopyHost(server, base)
    await createWorkspaceCopy(host, ws, { name: 'one' })
    server.client('src_wt_one')?.opened.set('a.txt', { rel: 'a.txt', action: 'edit' })
    server.failWhen = (args) => args.includes('clients')

    await expect(removeWorkspaceCopy(host, ws, 'one')).rejects.toThrow(/p4 clients/)
    expect(server.client('src_wt_one')).toBeDefined()
    expect(existsSync(join(base, 'ws.wt', 'one'))).toBe(true)
  })

  it('refuses shelves until the user chooses to delete them', async () => {
    const host = createFakeCopyHost(server, base)
    await createWorkspaceCopy(host, ws, { name: 'one' })
    const change = server.addPending('src_wt_one', 'shelved work', 2)

    await expect(removeWorkspaceCopy(host, ws, 'one')).rejects.toThrow(
      new RegExp(`${change}.*shelved`)
    )

    const removed = await removeWorkspaceCopy(
      host,
      ws,
      'one',
      { deleteShelves: true },
      { awaitFolderDeletion: true }
    )
    expect(removed.deletedShelves).toEqual([change])
    expect(server.client('src_wt_one')).toBeUndefined()
  })

  it('refuses a changelist with linked jobs before deleting its shelves', async () => {
    const host = createFakeCopyHost(server, base)
    await createWorkspaceCopy(host, ws, { name: 'one' })
    const change = server.addPending('src_wt_one', 'fixes a job', 2, ['JOB-1'])

    await expect(removeWorkspaceCopy(host, ws, 'one', { deleteShelves: true })).rejects.toThrow(
      `${change} (JOB-1)`
    )
    expect(server.client('src_wt_one')?.pending).toEqual([
      expect.objectContaining({ change, shelvedFiles: 2 })
    ])
    expect(existsSync(join(base, 'ws.wt', 'one'))).toBe(true)
  })

  it('deletes an unused child stream and keeps one with submitted work', async () => {
    const host = createFakeCopyHost(server, base)
    await createWorkspaceCopy(host, ws, {
      name: 'kid',
      stream: { kind: 'child' }
    })
    await createWorkspaceCopy(host, ws, {
      name: 'kept',
      stream: { kind: 'child' }
    })
    const kept = server.streams.get(`${STREAM}_wt_kept`.toLowerCase())
    if (kept) {
      kept.submits = 1
    }

    expect(
      (await removeWorkspaceCopy(host, ws, 'kid', {}, { awaitFolderDeletion: true })).streamDeleted
    ).toBe(true)
    const keptResult = await removeWorkspaceCopy(
      host,
      ws,
      'kept',
      {},
      { awaitFolderDeletion: true }
    )
    expect(keptResult.streamDeleted).toBe(false)
    expect(keptResult.note).toContain(`p4 copy -S ${STREAM}_wt_kept`)
  })

  it('deletes a child stream whose submitted work was copied up', async () => {
    const host = createFakeCopyHost(server, base)
    await createWorkspaceCopy(host, ws, { name: 'up', stream: { kind: 'child' } })
    const up = server.streams.get(`${STREAM}_wt_up`.toLowerCase())
    if (up) {
      up.submits = 1
    }
    server.istat = { integToParent: 'false', integFromParent: 'false' }
    const preview = await previewWorkspaceCopyRemoval(host, ws, 'up')
    expect(preview.childStream?.copiedUp).toBe(true)
    const removed = await removeWorkspaceCopy(host, ws, 'up', {}, { awaitFolderDeletion: true })
    expect(removed).toMatchObject({ streamDeleted: true, note: null })
  })

  it('deletes a child stream whose only work was a shelf the removal deletes', async () => {
    const host = createFakeCopyHost(server, base)
    await createWorkspaceCopy(host, ws, { name: 'shelf', stream: { kind: 'child' } })
    server.addPending('src_wt_shelf', 'wip', 1)
    const removed = await removeWorkspaceCopy(
      host,
      ws,
      'shelf',
      { deleteShelves: true },
      { awaitFolderDeletion: true }
    )
    expect(removed.streamDeleted).toBe(true)
  })

  it('refuses to delete a folder the client does not root at the expected copy path', async () => {
    const host = createFakeCopyHost(server, base)
    server.addSyncedClient('src_wt_odd', join(base, 'elsewhere'), STREAM)

    await expect(previewWorkspaceCopyRemoval(host, ws, 'odd')).rejects.toThrow(
      /Orca only deletes folders/
    )
    expect(existsSync(join(base, 'elsewhere', 'a.txt'))).toBe(true)
  })
})
