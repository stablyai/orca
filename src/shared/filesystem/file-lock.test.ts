import type * as FsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, readdir, rename, rm, stat, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { lock, type FileLockRelease } from './file-lock'

type Pause = {
  op: 'mkdir' | 'rename'
  path: string
  arrived: PromiseWithResolvers<void>
  resumed: PromiseWithResolvers<void>
}

const fsHooks = vi.hoisted(() => ({
  pauses: new Array<Pause>(),
  /** Directories created with an old mtime, as if their owner's last refresh was long ago. */
  backdated: new Set<string>(),
  /** Paths whose every directory reports one inode, as when a filesystem reuses a freed one. */
  reusedInode: new Set<string>()
}))

const STALE_EPOCH = new Date('2020-01-01T00:00:00.000Z')

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const pauseBefore = async (op: Pause['op'], path: string): Promise<void> => {
    const index = fsHooks.pauses.findIndex((pause) => pause.op === op && pause.path === path)
    if (index !== -1) {
      const [pause] = fsHooks.pauses.splice(index, 1)
      pause.arrived.resolve()
      await pause.resumed.promise
    }
  }
  return {
    ...actual,
    mkdir: async (path: string) => {
      await pauseBefore('mkdir', path)
      await actual.mkdir(path)
      if (fsHooks.backdated.delete(path)) {
        await actual.utimes(path, STALE_EPOCH, STALE_EPOCH)
      }
    },
    rename: async (from: string, to: string) => {
      await pauseBefore('rename', from)
      await actual.rename(from, to)
    },
    stat: async (path: string) => {
      const info = await actual.stat(path)
      return fsHooks.reusedInode.has(path) ? Object.assign(info, { ino: 1 }) : info
    }
  }
})

const resumeAll: (() => void)[] = []

/** Stops the next matching fs call before it runs. */
function pauseNext(op: Pause['op'], path: string) {
  const pause: Pause = {
    op,
    path,
    arrived: Promise.withResolvers<void>(),
    resumed: Promise.withResolvers<void>()
  }
  fsHooks.pauses.push(pause)
  resumeAll.push(pause.resumed.resolve)
  return { arrived: pause.arrived.promise, resume: () => pause.resumed.resolve() }
}

const tempDirs: string[] = []

async function createTarget() {
  const dir = await mkdtemp(join(tmpdir(), 'orca-file-lock-'))
  tempDirs.push(dir)
  const target = join(dir, 'state.json')
  return { dir, target, lockPath: `${target}.lock`, gatePath: `${target}.lock.reclaim` }
}

async function createStaleDirectory(path: string): Promise<void> {
  await mkdir(path)
  await utimes(path, STALE_EPOCH, STALE_EPOCH)
}

/** Locks `target` for an owner whose last refresh is already past every stale window. */
function lockAsStaleOwner(target: string): Promise<FileLockRelease> {
  fsHooks.backdated.add(`${target}.lock`)
  return lock(target, { stale: 60_000, retries: 0 })
}

/** One attempt: the release function, or the code it failed with. */
function attempt(target: string): Promise<FileLockRelease | string> {
  return lock(target, { stale: 2_000, retries: 0 }).catch((error: { code: string }) => error.code)
}

const isHeld = (outcome: FileLockRelease | string): outcome is FileLockRelease =>
  typeof outcome === 'function'

afterEach(async () => {
  vi.restoreAllMocks()
  for (const resume of resumeAll.splice(0)) {
    resume()
  }
  fsHooks.pauses.length = 0
  fsHooks.backdated.clear()
  fsHooks.reusedInode.clear()
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('file-lock', () => {
  it('enforces mutual exclusion with ELOCKED and leaves nothing behind on release', async () => {
    const { dir, target, lockPath } = await createTarget()

    const release = await lock(target, { retries: 0 })
    await expect(lock(target, { retries: 0 })).rejects.toMatchObject({ code: 'ELOCKED' })
    expect((await stat(lockPath)).isDirectory()).toBe(true)

    await release()
    expect(await readdir(dir)).toEqual([])

    const releaseAgain = await lock(target, { retries: 0 })
    await releaseAgain()
  })

  it('reclaims a stale lock directory whose mtime exceeds the stale window', async () => {
    const { dir, target, lockPath } = await createTarget()
    await createStaleDirectory(lockPath)

    const release = await lock(target, { stale: 2_000, retries: 0 })
    expect((await stat(lockPath)).mtimeMs).toBeGreaterThan(STALE_EPOCH.getTime())
    await release()
    expect(await readdir(dir)).toEqual([])
  })

  it('keeps one holder when the old owner releases and a contender acquires between the stale recheck and the rename', async () => {
    const { dir, target, lockPath, gatePath } = await createTarget()
    const releaseOldOwner = await lockAsStaleOwner(target)
    const beforeRename = pauseNext('rename', lockPath)
    const reclaimer = attempt(target)
    await beforeRename.arrived

    // Each runs until it finishes or has to wait for the paused reclaimer's gate.
    const releaseAtGate = pauseNext('mkdir', gatePath)
    const oldOwnerReleased = releaseOldOwner()
    await Promise.race([oldOwnerReleased, releaseAtGate.arrived])
    const contenderAtGate = pauseNext('mkdir', gatePath)
    const contender = attempt(target)
    await Promise.race([contender, contenderAtGate.arrived])

    releaseAtGate.resume()
    contenderAtGate.resume()
    beforeRename.resume()
    const outcomes = await Promise.all([reclaimer, contender])
    await oldOwnerReleased

    const holders = outcomes.filter(isHeld)
    expect(holders).toHaveLength(1)
    expect((await stat(lockPath)).mtimeMs).toBeGreaterThan(STALE_EPOCH.getTime())
    await holders[0]()
    expect(await readdir(dir)).toEqual([])
  })

  it('leaves a lock alone that replaced the stale one before the reclaimer got the gate', async () => {
    const { target, lockPath, gatePath } = await createTarget()
    const releaseOldOwner = await lockAsStaleOwner(target)
    const reclaimerAtGate = pauseNext('mkdir', gatePath)
    const reclaimer = attempt(target)
    await reclaimerAtGate.arrived

    await releaseOldOwner()
    const releaseNewOwner = await lock(target, { retries: 0 })
    const { ino } = await stat(lockPath)
    reclaimerAtGate.resume()

    expect(await reclaimer).toBe('ELOCKED')
    expect((await stat(lockPath)).ino).toBe(ino)
    await releaseNewOwner()
  })

  it('does not let a reclaimer suspended past its gate move the lock a later reclaimer took', async () => {
    const { dir, target, lockPath, gatePath } = await createTarget()
    await createStaleDirectory(lockPath)
    const beforeRename = pauseNext('rename', lockPath)
    const suspended = attempt(target)
    await beforeRename.arrived
    await utimes(gatePath, STALE_EPOCH, STALE_EPOCH)

    const releaseOwner = await lock(target, { stale: 2_000, retries: 0 })
    const { ino } = await stat(lockPath)
    beforeRename.resume()

    expect(await suspended).toBe('ELOCKED')
    expect((await stat(lockPath)).ino).toBe(ino)
    await releaseOwner()
    expect(await readdir(dir)).toEqual([])
  })

  it.each([
    ['before claiming it', []],
    ['after claiming it', ['claim']],
    ['after moving the lock into it', ['claim', 'claim/lock']]
  ])('recovers the gate of a reclaimer that crashed %s', async (_when, entries) => {
    const { dir, target, lockPath, gatePath } = await createTarget()
    await createStaleDirectory(lockPath)
    await mkdir(gatePath)
    for (const entry of entries) {
      await mkdir(join(gatePath, entry))
    }
    await utimes(gatePath, STALE_EPOCH, STALE_EPOCH)

    const release = await lock(target, { stale: 2_000, retries: 0 })
    await release()
    expect(await readdir(dir)).toEqual([])
  })

  it('reclaims nothing while another contender holds the gate, yet still takes a free lock', async () => {
    const { target, lockPath, gatePath } = await createTarget()
    await createStaleDirectory(lockPath)
    await mkdir(gatePath)
    await mkdir(join(gatePath, 'live'))

    await expect(lock(target, { stale: 2_000, retries: 0 })).rejects.toMatchObject({
      code: 'ELOCKED'
    })
    expect((await stat(lockPath)).mtimeMs).toBe(STALE_EPOCH.getTime())
    expect(await readdir(gatePath)).toEqual(['live'])

    await rm(lockPath, { recursive: true })
    const release = await lock(target, { stale: 2_000, retries: 0 })
    await rm(gatePath, { recursive: true })
    await release()
  })

  it('reports a release that could not get the gate instead of leaving the lock silently', async () => {
    const { target, lockPath, gatePath } = await createTarget()
    const release = await lock(target, { retries: 0 })
    const later = Date.now() + 3_600_000
    await mkdir(gatePath)
    // Still fresh once the clock passes the release's deadline.
    await utimes(gatePath, new Date(later), new Date(later))
    const atGate = pauseNext('mkdir', gatePath)
    const released = release()
    await atGate.arrived
    vi.spyOn(Date, 'now').mockReturnValue(later)
    atGate.resume()

    await expect(released).rejects.toMatchObject({ code: 'ETIMEDOUT' })
    expect((await stat(lockPath)).isDirectory()).toBe(true)
  })

  it('waits for a busy gate to refresh instead of reporting the lock lost', async () => {
    const { target, lockPath, gatePath } = await createTarget()
    const onCompromised = vi.fn()
    const release = await lock(target, { stale: 2_000, update: 1_000, retries: 0, onCompromised })
    const acquired = await stat(lockPath)
    await mkdir(gatePath)
    await mkdir(join(gatePath, 'live'))
    const refreshAtGate = pauseNext('mkdir', gatePath)
    await refreshAtGate.arrived
    const retryAtGate = pauseNext('mkdir', gatePath)
    refreshAtGate.resume()
    await retryAtGate.arrived
    await rm(gatePath, { recursive: true })
    retryAtGate.resume()

    await vi.waitFor(async () =>
      expect((await stat(lockPath)).mtimeMs).toBeGreaterThan(acquired.mtimeMs)
    )
    expect(onCompromised).not.toHaveBeenCalled()
    await release()
  })

  it('detects external lock removal via onCompromised and preserves a new owner lock', async () => {
    const { target, lockPath } = await createTarget()
    let compromisedError: Error | undefined
    const release = await lock(target, {
      stale: 2_000,
      update: 1_000,
      retries: 0,
      onCompromised: (error) => {
        compromisedError = error
      }
    })

    await rm(lockPath, { recursive: true, force: true })
    await vi.waitFor(
      () => {
        expect(compromisedError).toMatchObject({ code: 'ECOMPROMISED' })
      },
      { timeout: 3_000 }
    )

    // Another owner acquires the lock; releasing the compromised handle must not remove it.
    const releaseNewOwner = await lock(target, { retries: 0 })
    await release()
    expect((await stat(lockPath)).isDirectory()).toBe(true)
    await releaseNewOwner()
  })

  it('does not release a lock directory that replaced its own', async () => {
    const { dir, target, lockPath } = await createTarget()
    const release = await lock(target, { retries: 0 })
    // Created while the first still exists, so the two cannot share an inode.
    const replacement = join(dir, 'replacement')
    await mkdir(replacement)
    await rm(lockPath, { recursive: true })
    await rename(replacement, lockPath)

    await release()
    expect((await stat(lockPath)).isDirectory()).toBe(true)
  })

  it('does not release the lock of a reclaimer whose directory reused its inode', async () => {
    const { target, lockPath } = await createTarget()
    fsHooks.reusedInode.add(lockPath)
    const releaseOldOwner = await lockAsStaleOwner(target)
    const releaseNewOwner = await lock(target, { stale: 2_000, retries: 0 })

    await releaseOldOwner()
    expect((await stat(lockPath)).isDirectory()).toBe(true)
    await releaseNewOwner()
    await expect(stat(lockPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
