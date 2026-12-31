import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { dispatch } from '../../../src/cli/dispatch/dispatch'
import { RuntimeClient } from '../../../src/cli/runtime/client'
import { RuntimeRpcFailureError } from '../../../src/cli/runtime/connection/types'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { composeWorktreeId } from '#shared/worktree/id'
import { UNSTOPPED_PTY_REMOVAL_PREFIX } from '#shared/worktree/removal/removal'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '#shared/workspace/identity/workspace-scope'
import type { IpcHandleRegistrar } from '../../../src/main/ipc/lazy-ipc-handle-group'
import { registerWorktreeRemovalHandlers } from '../../../src/main/ipc/worktrees/removal/register-worktree-removal-handlers'
import { createWorktreeRemovalRegistry } from '../../../src/main/workspaces/removal/execution/worktree-removal-coordinator'
import { createSenderScopedRequestCancellations } from '../../../src/main/ipc/renderer-requests/sender-scoped-request-cancellation'
import { deleteLostContact } from '../../../src/main/runtime/workspaces/lifecycle/workspace-lifecycle-commands'
import { LiveChildWorkerRemovalRefusalError } from '../../../src/main/runtime/workspaces/removal/live-child-worker-refusal'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../src/main/persistence/persistence-test-harness'
import { LocalPtyProvider } from '../../../src/main/providers/local-pty/local-pty-provider'
import { OrcaRuntimeService } from '../../../src/main/runtime/orca-runtime'
import { registerBoundPty } from '../../../src/main/runtime/terminal/layout/bind-first-pane.test-fixture'
import { OrchestrationDb } from '../../../src/main/runtime/orchestration/db/orchestration-db'
import { RpcDispatcher } from '../../../src/main/runtime/rpc/dispatcher'
import { GIT_METHODS } from '../../../src/main/runtime/rpc/methods/source-control/git/git'
import { WORKTREE_METHODS } from '../../../src/main/runtime/rpc/methods/workspaces/worktree'
import { installRealWorkerThreadChildProcesses } from '../../../src/main/worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { loadWorktreeRemovalRecordsForStore } from '../../../src/main/workspaces/removal/worktree-removal-records-load'
import { closeWorktreeRemovalRecords } from '../../../src/main/workspaces/removal/worktree-removal-table'

installRealWorkerThreadChildProcesses()

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await closeWorktreeRemovalRecords()
  await closeTestStores()
  await removeTree(testState.dir)
})

async function setupFixture() {
  vi.stubEnv('ORCA_TERMINAL_HANDLE', '')
  vi.stubEnv('ORCA_PANE_KEY', '')
  vi.stubEnv('ORCA_SESSION_ID', '')

  testState.dir = await realpath(await mkdtemp(join(tmpdir(), 'orca-stale-dispatch-rm-')))
  const repoPath = join(testState.dir, 'repo')
  await mkdir(repoPath)
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: repoPath, windowsHide: true, encoding: 'utf8' }).trim()
  git('init', '-q')
  git('-c', 'user.name=T', '-c', 'user.email=t@e.invalid', 'commit', '--allow-empty', '-qm', 'seed')

  const store = createStore()
  await loadWorktreeRemovalRecordsForStore(store)
  const repo = makeRepo({ id: 'repo', path: repoPath })
  store.addRepo(repo)

  const db = new OrchestrationDb(':memory:')
  const provider = new LocalPtyProvider()
  const runtime = new OrcaRuntimeService(store, undefined, { getLocalProvider: () => provider })
  runtime.parts.crew.setOrchestrationDb(db)

  const rpc = new RpcDispatcher({
    runtime,
    methods: [...WORKTREE_METHODS, ...GIT_METHODS]
  })
  const client = new RuntimeClient(testState.dir, undefined, null, 'test-host', 'orca')
  vi.spyOn(client, 'call').mockImplementation(async (method, params, options) => {
    const status = runtime.parts.host.getStatus()
    if (method === 'status.get') {
      return { id: method, ok: true, result: status, _meta: { runtimeId: status.runtimeId } }
    }
    const selection = options?.requestSelection
    const request = selection?.paramsForStatus(status) ?? params
    selection?.onDispatch?.()
    const reply = await rpc.dispatch({ id: method, authToken: 'test', method, params: request })
    if (!reply.ok) {
      throw new RuntimeRpcFailureError(reply)
    }
    return reply
  })

  const addWorktree = (name: string, parentDir = testState.dir) => {
    const path = join(parentDir, name)
    git('worktree', 'add', '-qb', name, path)
    const id = composeWorktreeId(repo.id, path)
    store.setWorktreeMeta(hostWorktreeTarget({ id, hostId: 'local' }), { instanceId: name })
    const head = git('-C', path, 'rev-parse', 'HEAD')
    return { id, path, branch: `refs/heads/${name}`, head }
  }

  const runRm = async (
    selector: string,
    options: boolean | { force?: boolean; json?: boolean; catchError?: boolean } = false
  ) => {
    const {
      force = false,
      json = true,
      catchError = false
    } = typeof options === 'boolean' ? { force: options } : options
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const capture = () => ({
      stdout: log.mock.calls.map(([line]) => String(line)).join('\n'),
      stderr: error.mock.calls.map(([line]) => String(line)).join('\n')
    })
    try {
      await dispatch(['worktree', 'rm'], {
        client,
        cwd: repoPath,
        flags: new Map<string, string | boolean>([
          ['worktree', selector],
          ['force', force]
        ]),
        json
      })
      const output = capture()
      return json ? { ...JSON.parse(String(log.mock.calls.at(-1)?.[0])), ...output } : output
    } catch (thrown) {
      if (catchError) {
        return { error: thrown, ...capture() }
      }
      throw thrown
    } finally {
      log.mockRestore()
      error.mockRestore()
    }
  }

  return { repoPath, store, db, runtime, git, addWorktree, runRm }
}

function linkChild(
  store: ReturnType<typeof createStore>,
  parent: { id: string; instanceId: string },
  child: { id: string; instanceId: string }
): void {
  store.setWorktreeLineage(hostWorktreeTarget({ id: child.id, hostId: 'local' }), {
    worktreeId: child.id,
    worktreeInstanceId: child.instanceId,
    parentWorktreeId: parent.id,
    parentWorktreeInstanceId: parent.instanceId,
    origin: 'orchestration',
    capture: { source: 'orchestration-context', confidence: 'explicit' },
    createdAt: 1
  })
}

function insertWorker(
  db: OrchestrationDb,
  args: {
    dispatchId: string
    taskId: string
    state: string
    worktreeId: string
    handle: string
    processIncarnation?: string
  }
): void {
  db.db
    .prepare(
      `INSERT INTO dispatch_contexts (id, task_id, status, assignee_handle, process_incarnation)
       VALUES (?, ?, 'dispatched', ?, ?)`
    )
    .run(args.dispatchId, args.taskId, args.handle, args.processIncarnation ?? null)
  db.db
    .prepare(
      `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id, agent_terminal_handle)
       VALUES (?, ?, ?, ?)`
    )
    .run(args.dispatchId, args.state, args.worktreeId, args.handle)
}

it('removes a worktree without --force when a stale context-only dispatch record exists', async () => {
  const { db, addWorktree, runRm } = await setupFixture()
  try {
    const target = addWorktree('target')
    db.db
      .prepare(
        `INSERT INTO dispatch_contexts (id, task_id, status, assignee_handle)
         VALUES ('stale-ctx', 'task-stale', 'dispatched', 'stale-terminal')`
      )
      .run()

    const output = await runRm(`id:${target.id}`)
    expect(output.result.removed).toBe(true)
    expect(existsSync(target.path)).toBe(false)
  } finally {
    db.close()
  }
})

it('keeps a workspace holding an edit git status hides until the edit is gone', async () => {
  const { repoPath, db, git, addWorktree, runRm } = await setupFixture()
  try {
    const target = addWorktree('hidden-edit')
    const config = join(target.path, 'config.json')
    const large = join(target.path, 'large.bin')
    await writeFile(config, '{}')
    await writeFile(large, '')
    git('-C', target.path, 'add', '.')
    git(
      '-C',
      target.path,
      '-c',
      'user.name=T',
      '-c',
      'user.email=t@e.invalid',
      'commit',
      '-qm',
      'c'
    )
    git('-C', target.path, 'update-index', '--skip-worktree', 'config.json', 'large.bin')
    await writeFile(config, '{"mine":true}')
    await writeFile(join(repoPath, '.git', 'info', 'exclude'), '.env\n')
    await writeFile(join(target.path, '.env'), 'TOKEN=only-here')

    const refusal = 'Worktree has uncommitted or untracked changes.'
    const refused = await runRm(`id:${target.id}`, { json: false, catchError: true })
    expect(refused.error instanceof Error ? refused.error.message : '').toContain(refusal)
    expect(refused.stderr).toBe('')
    // Over the scan's 32 MB hash limit, so the scan is incomplete but still names config.json.
    await truncate(large, 33 * 1024 * 1024)
    await expect(runRm(`id:${target.id}`)).rejects.toThrow(refusal)
    expect(existsSync(config)).toBe(true)

    // Ignored files alone never block, and JSON reports the deleted local-only file.
    git('-C', target.path, 'update-index', '--no-skip-worktree', 'config.json', 'large.bin')
    git('-C', target.path, 'checkout', '-q', '--', '.')
    const removedHidden = await runRm(`id:${target.id}`)
    expect(removedHidden.result.removed).toBe(true)
    expect(removedHidden.result.localOnlyFiles).toEqual({
      count: 1,
      paths: ['.env'],
      complete: true
    })
    expect(existsSync(target.path)).toBe(false)

    // A checkout deleted by hand, or left without its .git, fails the same scan and must stay
    // removable. Inside the project, Git answers for the enclosing repository instead, so
    // neither case may report local-only files as removed.
    const gone = addWorktree('gone')
    await removeTree(gone.path)
    const goneResult = await runRm(`id:${gone.id}`)
    expect(goneResult.result.removed).toBe(true)
    expect(goneResult.result.localOnlyFiles).toBeUndefined()
    const goneText = addWorktree('gone-text')
    await removeTree(goneText.path)
    const goneTextOut = await runRm(`id:${goneText.id}`, { json: false })
    expect(goneTextOut.stdout).toBe('removed: true')
    expect(goneTextOut.stderr).toBe('')
    const nested = addWorktree('nested', join(repoPath, '.worktrees'))
    await writeFile(join(nested.path, '.env'), 'TOKEN=left-on-disk')
    await removeTree(join(nested.path, '.git'))
    const nestedResult = await runRm(`id:${nested.id}`)
    expect(nestedResult.result.removed).toBe(true)
    expect(nestedResult.result.localOnlyFiles).toBeUndefined()
    expect(nestedResult.stderr).toBe('')
    expect(existsSync(join(nested.path, '.env'))).toBe(true)
    const nestedText = addWorktree('nested-text', join(repoPath, '.worktrees'))
    await writeFile(join(nestedText.path, '.env'), 'TOKEN=left-on-disk')
    await removeTree(join(nestedText.path, '.git'))
    const nestedTextOut = await runRm(`id:${nestedText.id}`, { json: false })
    expect(nestedTextOut.stdout).toBe('removed: true')
    expect(nestedTextOut.stderr).toBe('')
    expect(existsSync(join(nestedText.path, '.env'))).toBe(true)
  } finally {
    db.close()
  }
})

it('reports deleted local-only ignored files on unforced removal and stays silent for clean or --force', async () => {
  const { repoPath, db, addWorktree, runRm } = await setupFixture()
  try {
    await writeFile(join(repoPath, '.git', 'info', 'exclude'), '.env\n')

    const withEnvText = addWorktree('env-text')
    await writeFile(join(withEnvText.path, '.env'), 'SECRET=1')
    const textOut = await runRm(`id:${withEnvText.id}`, { json: false })
    expect(textOut.stdout).toBe('removed: true')
    expect(textOut.stderr).toBe(
      'warning: found 1 local-only file before removal (no copy in main checkout):\n  .env'
    )
    expect(existsSync(withEnvText.path)).toBe(false)

    const withEnvJson = addWorktree('env-json')
    await writeFile(join(withEnvJson.path, '.env'), 'SECRET=2')
    const jsonOut = await runRm(`id:${withEnvJson.id}`)
    expect(jsonOut.result.removed).toBe(true)
    expect(jsonOut.result.localOnlyFiles).toEqual({
      count: 1,
      paths: ['.env'],
      complete: true
    })
    expect(jsonOut.stderr).toBe('')
    expect(existsSync(withEnvJson.path)).toBe(false)

    const cleanText = addWorktree('clean-text')
    const cleanTextOut = await runRm(`id:${cleanText.id}`, { json: false })
    expect(cleanTextOut.stdout).toBe('removed: true')
    expect(cleanTextOut.stderr).toBe('')

    const cleanJson = addWorktree('clean-json')
    const cleanJsonOut = await runRm(`id:${cleanJson.id}`)
    expect(cleanJsonOut.result.removed).toBe(true)
    expect(cleanJsonOut.result.localOnlyFiles).toBeUndefined()

    const forcedText = addWorktree('forced-text')
    await writeFile(join(forcedText.path, '.env'), 'SECRET=3')
    const forcedTextOut = await runRm(`id:${forcedText.id}`, { force: true, json: false })
    expect(forcedTextOut.stdout).toBe('removed: true')
    expect(forcedTextOut.stderr).toBe('')
    expect(existsSync(forcedText.path)).toBe(false)

    const forcedJson = addWorktree('forced-json')
    await writeFile(join(forcedJson.path, '.env'), 'SECRET=4')
    const forcedJsonOut = await runRm(`id:${forcedJson.id}`, true)
    expect(forcedJsonOut.result.removed).toBe(true)
    expect(forcedJsonOut.result.localOnlyFiles).toBeUndefined()
    expect(existsSync(forcedJson.path)).toBe(false)
  } finally {
    db.close()
  }
})

it('allows removal for dead-handle, settled, and DB-error cases without blocking', async () => {
  const { store, db, runtime, addWorktree, runRm } = await setupFixture()
  try {
    // Unsettled dispatch whose handle has no live PTY does not block.
    const deadParent = addWorktree('dead-parent')
    const deadChild = addWorktree('dead-child')
    linkChild(
      store,
      { id: deadParent.id, instanceId: 'dead-parent' },
      { id: deadChild.id, instanceId: 'dead-child' }
    )
    insertWorker(db, {
      dispatchId: 'dead-ctx',
      taskId: 'task-dead',
      state: 'ready',
      worktreeId: deadChild.id,
      handle: 'term_missing'
    })
    expect((await runRm(`id:${deadParent.id}`)).result.removed).toBe(true)
    expect(existsSync(deadParent.path)).toBe(false)

    // Settled dispatch never blocks even if its PTY is still connected.
    const settledParent = addWorktree('settled-parent')
    const settledChild = addWorktree('settled-child')
    linkChild(
      store,
      { id: settledParent.id, instanceId: 'settled-parent' },
      { id: settledChild.id, instanceId: 'settled-child' }
    )
    runtime.parts.registry.registerPty('pty-settled-child', settledChild.id)
    const settledHandle = (await runtime.parts.queries.listTerminals(`id:${settledChild.id}`, 10))
      .terminals[0]!.handle
    insertWorker(db, {
      dispatchId: 'settled-ctx',
      taskId: 'task-settled',
      state: 'succeeded',
      worktreeId: settledChild.id,
      handle: settledHandle
    })
    expect((await runRm(`id:${settledParent.id}`)).result.removed).toBe(true)
    expect(existsSync(settledParent.path)).toBe(false)

    // Unreadable/throwing orchestration DB fails open with a warning (never "Could not verify"),
    // and childless removals skip opening or querying the orchestration DB altogether.
    const childless = addWorktree('childless-no-db')
    const getDbSpy = vi.spyOn(runtime.parts.orchestration, 'getExistingOrchestrationDb')
    expect((await runRm(`id:${childless.id}`)).result.removed).toBe(true)
    expect(getDbSpy).not.toHaveBeenCalled()
    getDbSpy.mockRestore()

    const dbErrParent = addWorktree('db-err-parent')
    const dbErrChild = addWorktree('db-err-child')
    linkChild(
      store,
      { id: dbErrParent.id, instanceId: 'db-err-parent' },
      { id: dbErrChild.id, instanceId: 'db-err-child' }
    )
    runtime.parts.registry.registerPty('pty-db-err-child', dbErrChild.id)
    await runtime.parts.queries.listTerminals(`id:${dbErrChild.id}`, 10)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(runtime.parts.orchestration, 'getExistingOrchestrationDb').mockImplementation(() => {
      throw new Error('unable to open database file')
    })
    expect((await runRm(`id:${dbErrParent.id}`)).result.removed).toBe(true)
    expect(existsSync(dbErrParent.path)).toBe(false)
    expect(warn).toHaveBeenCalledWith(
      'Workspace removal could not read child worker activity',
      expect.any(Error)
    )
  } finally {
    db.close()
  }
})

it('refuses parent removal across id/path/branch/name selectors and --force while child worker is live, then allows after exit', async () => {
  const { store, db, runtime, addWorktree, runRm } = await setupFixture()
  try {
    const parent = addWorktree('live-parent')
    const child = addWorktree('live-child')
    store.setWorktreeMeta(hostWorktreeTarget({ id: parent.id, hostId: 'local' }), {
      displayName: 'Live Parent'
    })
    linkChild(
      store,
      { id: parent.id, instanceId: 'live-parent' },
      { id: child.id, instanceId: 'live-child' }
    )
    runtime.parts.registry.registerPty('pty-live-child', child.id, null, {
      tabId: 'pty:pty-live-child',
      leafId: 'pty:pty-live-child',
      incarnationId: 'inc-live-1'
    })
    const { records, queries } = runtime.parts
    const { handle } = (await queries.listTerminals(`id:${child.id}`, 10)).terminals[0]!
    expect(records.getTerminalProcessIncarnation(handle)).toBe('pty-live-child:inc-live-1')
    insertWorker(db, {
      dispatchId: 'live-ctx',
      taskId: 'task-live-1',
      state: 'ready',
      worktreeId: child.id,
      handle,
      processIncarnation: records.getTerminalProcessIncarnation(handle) ?? undefined
    })

    const expected =
      'Cannot remove Live Parent: child workspace live-child has a running worker (task task-live-1). Stop the worker or wait for it to finish, then retry.'
    for (const [selector, force] of [
      [`id:${parent.id}`, false],
      [`id:${parent.id}`, true],
      [`path:${parent.path}`, false],
      ['branch:live-parent', false],
      ['name:Live Parent', false]
    ] as const) {
      await expect(runRm(selector, force)).rejects.toThrow(expected)
      expect(existsSync(parent.path)).toBe(true)
    }

    await runtime.parts.exits.onPtyExit('pty-live-child', 0)
    expect((await runRm(`id:${parent.id}`)).result.removed).toBe(true)
    expect(existsSync(parent.path)).toBe(false)
  } finally {
    db.close()
  }
})

it('refuses removing a parent while a child worker runs in a renderer-adopted visible tab', async () => {
  const { store, db, runtime, addWorktree, runRm } = await setupFixture()
  try {
    const parent = addWorktree('tab-parent')
    const child = addWorktree('tab-child')
    linkChild(
      store,
      { id: parent.id, instanceId: 'tab-parent' },
      { id: child.id, instanceId: 'tab-child' }
    )
    const tabId = '11111111-1111-4111-8111-111111111111'
    const leafId = '22222222-2222-4222-8222-222222222222'
    runtime.parts.registry.registerPty('pty-tab-child', child.id)
    await runtime.parts.graph.syncWindowGraph(1, {
      tabs: [{ tabId, worktreeId: child.id, title: 'Codex', activeLeafId: leafId, layout: null }],
      leaves: [{ tabId, worktreeId: child.id, leafId, paneRuntimeId: 1, ptyId: 'pty-tab-child' }]
    })
    const handle = (await runtime.parts.queries.listTerminals(`id:${child.id}`, 10)).terminals[0]!
      .handle
    insertWorker(db, {
      dispatchId: 'tab-ctx',
      taskId: 'task-tab-1',
      state: 'ready',
      worktreeId: child.id,
      handle
    })

    await expect(runRm(`id:${parent.id}`, true)).rejects.toThrow(
      'Cannot remove tab-parent: child workspace tab-child has a running worker (task task-tab-1).'
    )
    expect(existsSync(parent.path)).toBe(true)

    await runtime.parts.exits.onPtyExit('pty-tab-child', 0)
    expect((await runRm(`id:${parent.id}`)).result.removed).toBe(true)
    expect(existsSync(parent.path)).toBe(false)
  } finally {
    db.close()
  }
})

it('guards nested A -> B -> C before deleting any child (CLI and desktop IPC), while allowing removing A when B is kept', async () => {
  const { store, db, runtime, addWorktree } = await setupFixture()
  try {
    // 1. Nested checkout: B lives inside A's directory, and C is a lineage child of B with a live worker.
    const outer = addWorktree('nested-a')
    const middle = addWorktree('nested-b', outer.path)
    const leaf = addWorktree('nested-c')
    linkChild(
      store,
      { id: middle.id, instanceId: 'nested-b' },
      { id: leaf.id, instanceId: 'nested-c' }
    )
    runtime.parts.registry.registerPty('pty-nested-c', leaf.id)
    const leafHandle = (await runtime.parts.queries.listTerminals(`id:${leaf.id}`, 10))
      .terminals[0]!.handle
    insertWorker(db, {
      dispatchId: 'nested-ctx',
      taskId: 'task-nested',
      state: 'ready',
      worktreeId: leaf.id,
      handle: leafHandle
    })

    const approved = [
      { path: middle.path, head: middle.head, branch: middle.branch },
      { path: outer.path, head: outer.head, branch: outer.branch }
    ]
    await expect(
      runtime.parts.workspaceRemoval.nestedWorktreeRemoval.remove(`id:${outer.id}`, approved, {
        force: true
      })
    ).rejects.toThrow(
      'Cannot remove nested-b: child workspace nested-c has a running worker (task task-nested).'
    )
    expect(existsSync(middle.path)).toBe(true)
    expect(existsSync(outer.path)).toBe(true)

    // Desktop IPC inner remove() refuses the same nested A -> B -> C plan before touching disk.
    const handlers = new Map<string, Parameters<IpcHandleRegistrar['handle']>[1]>()
    registerWorktreeRemovalHandlers(
      {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Test stub only registers IPC handler; BrowserWindow methods are unused when the guard refuses.
        mainWindow: {} as BrowserWindow,
        store,
        runtime,
        detectedWorktreeCancellations: createSenderScopedRequestCancellations(),
        worktreeRemovalsInFlight: createWorktreeRemovalRegistry()
      },
      {
        handle: (channel, listener) => {
          handlers.set(channel, listener)
        }
      }
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Empty invoke event is unused by worktrees:remove handler.
    const fakeEvent = {} as IpcMainInvokeEvent
    await expect(
      handlers.get('worktrees:remove')!(fakeEvent, {
        worktreeId: outer.id,
        force: true,
        approvedNestedWorktrees: approved
      })
    ).rejects.toThrow(
      'Cannot remove nested-b: child workspace nested-c has a running worker (task task-nested).'
    )
    expect(existsSync(middle.path)).toBe(true)
    expect(existsSync(outer.path)).toBe(true)

    // 2. Removing A while grandchild C runs under a KEPT B is allowed.
    const keptA = addWorktree('kept-a')
    const keptB = addWorktree('kept-b')
    const keptC = addWorktree('kept-c')
    linkChild(store, { id: keptA.id, instanceId: 'kept-a' }, { id: keptB.id, instanceId: 'kept-b' })
    linkChild(store, { id: keptB.id, instanceId: 'kept-b' }, { id: keptC.id, instanceId: 'kept-c' })
    runtime.parts.registry.registerPty('pty-kept-c', keptC.id)
    const keptHandle = (await runtime.parts.queries.listTerminals(`id:${keptC.id}`, 10))
      .terminals[0]!.handle
    insertWorker(db, {
      dispatchId: 'kept-ctx',
      taskId: 'task-kept-c',
      state: 'ready',
      worktreeId: keptC.id,
      handle: keptHandle
    })
    await expect(
      runtime.parts.workspaces.removeManagedWorktree(`id:${keptA.id}`, {
        waitForBackgroundRemoval: true
      })
    ).resolves.toMatchObject({})
    expect(existsSync(keptA.path)).toBe(false)
    expect(existsSync(keptB.path)).toBe(true)
  } finally {
    db.close()
  }
})

it('guards folder workspaces, SSH twins, Windows casing, recreated parents, and deleteLostContact', async () => {
  const { store, db, runtime, addWorktree } = await setupFixture()
  try {
    // 1. Folder workspace parent (including cross-host SSH folder & ancestor project-group delete) refused until child worker exits.
    const ancestorGroup = store.createProjectGroup({
      name: 'Ancestor Group',
      parentPath: testState.dir,
      createdFrom: 'manual'
    })
    const group = store.createProjectGroup({
      name: 'Group',
      parentPath: testState.dir,
      parentGroupId: ancestorGroup.id,
      connectionId: 'ssh-folder-box',
      createdFrom: 'manual'
    })
    const folder = store.createFolderWorkspace({
      projectGroupId: group.id,
      name: 'Parent Folder',
      folderPath: testState.dir,
      connectionId: 'ssh-folder-box'
    })
    const folderChild = addWorktree('folder-child')
    store.setFolderParentLineage(hostWorktreeTarget({ id: folderChild.id, hostId: 'local' }), {
      childWorkspaceKey: worktreeWorkspaceKey(folderChild.id),
      childInstanceId: 'folder-child',
      parentWorkspaceKey: folderWorkspaceKey(folder.id),
      origin: 'orchestration',
      capture: { source: 'orchestration-context', confidence: 'explicit' },
      createdAt: 1
    })
    runtime.parts.registry.registerPty('pty-folder-child', folderChild.id)
    const folderHandle = (await runtime.parts.queries.listTerminals(`id:${folderChild.id}`, 10))
      .terminals[0]!.handle
    insertWorker(db, {
      dispatchId: 'folder-ctx',
      taskId: 'task-folder',
      state: 'ready',
      worktreeId: folderChild.id,
      handle: folderHandle
    })
    // Structured-worker row in the same DB must not trigger structured refusal lookups or false blocks.
    insertWorker(db, {
      dispatchId: 'structured-ctx',
      taskId: 'task-structured',
      state: 'ready',
      worktreeId: folderChild.id,
      handle: 'dispatch:structured-ctx'
    })
    await expect(runtime.deleteFolderWorkspace(folder.id)).rejects.toThrow(
      'Cannot remove Parent Folder: child workspace folder-child has a running worker (task task-folder).'
    )
    await expect(runtime.deleteProjectGroup(group.id)).rejects.toThrow(
      'Cannot remove Parent Folder: child workspace folder-child has a running worker (task task-folder).'
    )
    await expect(runtime.deleteProjectGroup(ancestorGroup.id)).rejects.toThrow(
      'Cannot remove Parent Folder: child workspace folder-child has a running worker (task task-folder).'
    )
    const botFolder = store.createFolderWorkspace({
      projectGroupId: group.id,
      name: 'Bot Home',
      folderPath: testState.dir
    })
    store.setFolderParentLineage(hostWorktreeTarget({ id: folderChild.id, hostId: 'local' }), {
      childWorkspaceKey: worktreeWorkspaceKey(folderChild.id),
      childInstanceId: 'folder-child',
      parentWorkspaceKey: folderWorkspaceKey(botFolder.id),
      origin: 'orchestration',
      capture: { source: 'orchestration-context', confidence: 'explicit' },
      createdAt: 1
    })
    await expect(
      runtime.deleteFolderWorkspace(botFolder.id, { allowBotHome: true })
    ).resolves.toMatchObject({ deleted: true })
    await runtime.parts.exits.onPtyExit('pty-folder-child', 0)
    await expect(runtime.deleteFolderWorkspace(folder.id)).resolves.toMatchObject({ deleted: true })

    // 2. SSH twin PTY never blocks a local parent with the same worktree id.
    const twinParent = addWorktree('twin-parent')
    const twinChild = addWorktree('twin-child')
    linkChild(
      store,
      { id: twinParent.id, instanceId: 'twin-parent' },
      { id: twinChild.id, instanceId: 'twin-child' }
    )
    runtime.parts.registry.registerPty('pty-ssh-twin', twinChild.id, 'ssh-box')
    const sshHandle = (await runtime.parts.queries.listTerminals(`id:${twinChild.id}`, 10))
      .terminals[0]!.handle
    insertWorker(db, {
      dispatchId: 'ssh-twin-ctx',
      taskId: 'task-ssh-twin',
      state: 'ready',
      worktreeId: twinChild.id,
      handle: sshHandle
    })
    expect(() =>
      runtime.parts.workspaces.assertNoLiveChildWorker(twinParent.id, 'local')
    ).not.toThrow()
    expect(() =>
      runtime.parts.workspaces.assertNoLiveChildWorker(twinParent.id, 'ssh:ssh-box')
    ).toThrow(LiveChildWorkerRemovalRefusalError)

    // 3. Windows path casing: differently-cased target & dispatch worktree_id refuse; recreated parent passes.
    const winParent = 'repo::C:/LiveParent'
    const winChild = 'repo::C:/LiveChild'
    store.setWorktreeMeta(hostWorktreeTarget({ id: winParent, hostId: 'local' }), {
      instanceId: 'win-parent-1'
    })
    linkChild(
      store,
      { id: winParent, instanceId: 'win-parent-1' },
      { id: winChild, instanceId: 'win-child-1' }
    )
    runtime.parts.registry.registerPty('pty-win-child', winChild)
    const winHandle = (await runtime.parts.queries.listTerminals(`id:${winChild}`, 10))
      .terminals[0]!.handle
    insertWorker(db, {
      dispatchId: 'win-ctx',
      taskId: 'task-win',
      state: 'ready',
      worktreeId: 'repo::c:/livechild',
      handle: winHandle
    })
    expect(() =>
      runtime.parts.workspaces.assertNoLiveChildWorker('repo::c:/liveparent', 'local')
    ).toThrow(LiveChildWorkerRemovalRefusalError)
    // Recreated parent (different instanceId under canonical C:/ casing) is not blocked even via lowercase target.
    store.setWorktreeMeta(hostWorktreeTarget({ id: winParent, hostId: 'local' }), {
      instanceId: 'win-parent-2'
    })
    expect(() =>
      runtime.parts.workspaces.assertNoLiveChildWorker('repo::c:/liveparent', 'local')
    ).not.toThrow()

    // Windows PTY filed with lowercase drive/path still matches canonical lineage & dispatch.
    const winPtyParent = 'repo::C:/PtyCaseParent'
    const winPtyChild = 'repo::C:/PtyCaseChild'
    store.setWorktreeMeta(hostWorktreeTarget({ id: winPtyParent, hostId: 'local' }), {
      instanceId: 'win-pty-parent'
    })
    linkChild(
      store,
      { id: winPtyParent, instanceId: 'win-pty-parent' },
      { id: winPtyChild, instanceId: 'win-pty-child' }
    )
    runtime.parts.registry.registerPty('pty-win-lower', 'repo::c:/ptycasechild')
    const winLowerHandle = (
      await runtime.parts.queries.listTerminals('id:repo::c:/ptycasechild', 10)
    ).terminals[0]!.handle
    insertWorker(db, {
      dispatchId: 'win-lower-ctx',
      taskId: 'task-win-lower',
      state: 'ready',
      worktreeId: winPtyChild,
      handle: winLowerHandle
    })
    expect(() => runtime.parts.workspaces.assertNoLiveChildWorker(winPtyParent, 'local')).toThrow(
      LiveChildWorkerRemovalRefusalError
    )
    // Unrelated Windows workers with minted handles trigger zero orchestration DB requests on a childless target.
    const unrelatedDbSpy = vi.spyOn(runtime.parts.orchestration, 'getExistingOrchestrationDb')
    expect(() =>
      runtime.parts.workspaces.assertNoLiveChildWorker('other-repo::C:/UnrelatedTarget', 'local')
    ).not.toThrow()
    expect(unrelatedDbSpy).not.toHaveBeenCalled()
    unrelatedDbSpy.mockRestore()

    // Legacy upgraded profile with only worktreeLineageById (no workspaceLineageByChildKey mirror) still refuses.
    const legacyParent = addWorktree('legacy-parent')
    const legacyChild = addWorktree('legacy-child')
    linkChild(
      store,
      { id: legacyParent.id, instanceId: 'legacy-parent' },
      { id: legacyChild.id, instanceId: 'legacy-child' }
    )
    store.removeWorkspaceLineage(
      (row) => row.childWorkspaceKey === worktreeWorkspaceKey(legacyChild.id)
    )
    runtime.parts.registry.registerPty('pty-legacy-child', legacyChild.id)
    const legacyHandle = (await runtime.parts.queries.listTerminals(`id:${legacyChild.id}`, 10))
      .terminals[0]!.handle
    insertWorker(db, {
      dispatchId: 'legacy-ctx',
      taskId: 'task-legacy',
      state: 'ready',
      worktreeId: legacyChild.id,
      handle: legacyHandle
    })
    expect(() =>
      runtime.parts.workspaces.assertNoLiveChildWorker(legacyParent.id, 'local')
    ).toThrow(LiveChildWorkerRemovalRefusalError)

    // Replaced preallocated handle on the same connected PTY incarnation still refuses via the retained handle record.
    const rebindParent = addWorktree('rebind-parent')
    const rebindChild = addWorktree('rebind-child')
    linkChild(
      store,
      { id: rebindParent.id, instanceId: 'rebind-parent' },
      { id: rebindChild.id, instanceId: 'rebind-child' }
    )
    const rebindPtyId = 'pty-rebind-child'
    const originalHandle = 'term_rebind_original'
    const replacementHandle = 'term_rebind_replacement'
    registerBoundPty(runtime, rebindPtyId, rebindChild.id, null, {
      tabId: 'tab-rebind',
      leafId: '11111111-1111-4111-8111-111111111111',
      incarnationId: 'inc-rebind',
      terminalHandle: originalHandle
    })
    await runtime.parts.graph.syncWindowGraph(1, {
      tabs: [
        {
          tabId: 'tab-rebind',
          worktreeId: rebindChild.id,
          title: 'Terminal',
          activeLeafId: '11111111-1111-4111-8111-111111111111',
          layout: null
        }
      ],
      leaves: [
        {
          tabId: 'tab-rebind',
          leafId: '11111111-1111-4111-8111-111111111111',
          ptyId: rebindPtyId,
          worktreeId: rebindChild.id,
          paneRuntimeId: 1
        }
      ]
    })
    insertWorker(db, {
      dispatchId: 'rebind-ctx',
      taskId: 'task-rebind',
      state: 'ready',
      worktreeId: rebindChild.id,
      handle: originalHandle,
      processIncarnation: `${rebindPtyId}:inc-rebind`
    })
    registerBoundPty(runtime, rebindPtyId, rebindChild.id, null, {
      tabId: 'tab-rebind',
      leafId: '11111111-1111-4111-8111-111111111111',
      incarnationId: 'inc-rebind',
      terminalHandle: replacementHandle
    })
    expect(
      (await runtime.parts.queries.listTerminals(`id:${rebindChild.id}`, 10)).terminals[0]?.handle
    ).toBe(replacementHandle)
    expect(() =>
      runtime.parts.workspaces.assertNoLiveChildWorker(rebindParent.id, 'local')
    ).toThrow(LiveChildWorkerRemovalRefusalError)
    // A new incarnation retires the predecessor handle record and stops refusing.
    registerBoundPty(runtime, rebindPtyId, rebindChild.id, null, {
      tabId: 'tab-rebind',
      leafId: '11111111-1111-4111-8111-111111111111',
      incarnationId: 'inc-rebind-2',
      terminalHandle: 'term_rebind_next_incarnation'
    })
    expect(() =>
      runtime.parts.workspaces.assertNoLiveChildWorker(rebindParent.id, 'local')
    ).not.toThrow()

    // 4. deleteLostContact classifies refusal definitely even if a workspace label quotes a PTY marker.
    expect(
      deleteLostContact(
        new LiveChildWorkerRemovalRefusalError(
          `Cannot remove ${UNSTOPPED_PTY_REMOVAL_PREFIX} x: child workspace y has a running worker`
        )
      )
    ).toBe(false)
  } finally {
    await new Promise((resolve) => setImmediate(resolve))
    db.close()
  }
})
