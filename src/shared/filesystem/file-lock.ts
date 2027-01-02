import { randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import { mkdir, readdir, realpath, rename, rm, rmdir, stat, utimes } from 'node:fs/promises'
import { join } from 'node:path'

export type FileLockRetryOptions = {
  retries?: number
  factor?: number
  minTimeout?: number
  maxTimeout?: number
  randomize?: boolean
  maxRetryTime?: number
}

export type FileLockOptions = {
  stale?: number
  update?: number
  retries?: number | FileLockRetryOptions
  realpath?: boolean
  lockfilePath?: string
  onCompromised?: (error: Error) => void
}

export type FileLockRelease = () => Promise<void>

type NormalizedRetries = {
  retries: number
  factor: number
  minTimeout: number
  maxTimeout: number
  randomize: boolean
  maxRetryTime: number
}

const DEFAULT_STALE_MS = 10_000
const MIN_STALE_MS = 2_000
const MAX_TIMEOUT_MS = 2_147_483_647
// Tolerate coarse filesystem mtime granularity (FAT/HFS+/some Docker mounts round to 1-2s).
const MTIME_TOLERANCE_MS = 2_000

// Whoever removes or refreshes an existing lock first enters its gate, the `<lock>.reclaim`
// directory, so a stale reclaim never has a release or refresh between its check and its rename.
// Creating a lock needs no gate: `mkdir` cannot succeed until the old directory is gone.
// Programs that know only the lock directory (Claude Code, older Orca) skip the gate, so against
// them a reclaim is no stronger than proper-lockfile's own.
//
// Every contender must agree on this window, whatever its own `stale`. A holder makes a few fs
// calls; the window leaves room for timestamps rounded to 2s.
const GATE_STALE_MS = 5_000
const GATE_POLL_MS = 10
const GATE_WAIT_MS = 250
// Outlasts a crashed holder's gate: a release has no later attempt to fall back on.
const GATE_RELEASE_WAIT_MS = GATE_STALE_MS + 2_000
const REMOVE_OPTIONS = { recursive: true, force: true, maxRetries: 3, retryDelay: 25 } as const

function getErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = error.code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

function createLockError(message: string, code: string, file?: string): Error & { code: string } {
  const error = Object.assign(new Error(message), { code, ...(file ? { file } : {}) })
  return error
}

function normalizeRetries(retries: FileLockOptions['retries']): NormalizedRetries {
  if (typeof retries === 'number') {
    return {
      retries: Math.max(0, retries),
      factor: 2,
      minTimeout: 1_000,
      maxTimeout: Infinity,
      randomize: false,
      maxRetryTime: Infinity
    }
  }
  return {
    retries: Math.max(0, retries?.retries ?? 0),
    factor: retries?.factor ?? 2,
    minTimeout: retries?.minTimeout ?? 1_000,
    maxTimeout: retries?.maxTimeout ?? Infinity,
    randomize: retries?.randomize ?? false,
    maxRetryTime: retries?.maxRetryTime ?? Infinity
  }
}

function computeRetryDelay(attempt: number, config: NormalizedRetries): number {
  const randomFactor = config.randomize ? 1 + Math.random() : 1
  const raw = Math.round(randomFactor * config.minTimeout * config.factor ** attempt)
  return Math.min(raw, config.maxTimeout)
}

// Its own copy: plain Node scripts load this file and cannot resolve an extensionless import.
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

async function resolveLockPath(filePath: string, options: FileLockOptions): Promise<string> {
  if (options.lockfilePath) {
    return options.lockfilePath
  }
  const resolved = options.realpath ? await realpath(filePath) : filePath
  return `${resolved}.lock`
}

function sameLockDirectory(
  expected: Pick<Stats, 'dev' | 'ino' | 'birthtimeMs'>,
  current: Pick<Stats, 'dev' | 'ino' | 'birthtimeMs' | 'mtimeMs'>,
  expectedMtimeMs: number
): boolean {
  const sameIdentity =
    expected.ino > 0 && current.ino > 0
      ? expected.ino === current.ino && expected.dev === current.dev
      : Math.abs(current.birthtimeMs - expected.birthtimeMs) <= MTIME_TOLERANCE_MS
  // Filesystems reuse inode numbers, so a directory that replaced a stale one can share its inode;
  // its mtime is then later than the owner's last refresh by more than the stale window.
  return sameIdentity && Math.abs(current.mtimeMs - expectedMtimeMs) <= MTIME_TOLERANCE_MS
}

async function tryCreateDirectory(lockPath: string): Promise<boolean> {
  try {
    await mkdir(lockPath)
    return true
  } catch (error) {
    const code = getErrorCode(error)
    if (code === 'EEXIST' || (process.platform === 'win32' && code === 'EPERM')) {
      return false
    }
    throw error
  }
}

async function statIfPresent(path: string): Promise<Stats | null> {
  return stat(path).catch((error: unknown) => {
    if (getErrorCode(error) === 'ENOENT') {
      return null
    }
    throw error
  })
}

function isOlderThan(info: Stats, ageMs: number): boolean {
  return Date.now() - info.mtimeMs > ageMs
}

/** Another contender changed the path first, or Windows still has it open. */
function isContentionError(error: unknown): boolean {
  const code = getErrorCode(error)
  return (
    code === 'ENOENT' ||
    code === 'EEXIST' ||
    code === 'ENOTEMPTY' ||
    (process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY'))
  )
}

/** Returns this contender's claim directory inside the gate, or null while another holds it. */
async function tryEnterGate(gatePath: string): Promise<string | null> {
  if (!(await tryCreateDirectory(gatePath))) {
    return null
  }
  const name = randomUUID()
  const claimPath = join(gatePath, name)
  try {
    await mkdir(claimPath)
    // An eviction can replace the empty gate before the claim lands, leaving two claims in one
    // gate. Each contender claims before it looks, so at most one of them sees itself alone.
    const names = await readdir(gatePath)
    if (names.length === 1 && names[0] === name) {
      return claimPath
    }
  } catch (error) {
    if (!isContentionError(error)) {
      await leaveGate(gatePath, claimPath)
      throw error
    }
  }
  await leaveGate(gatePath, claimPath)
  return null
}

async function leaveGate(gatePath: string, claimPath: string): Promise<void> {
  // Best effort: the caller's outcome is already decided, and leftovers go stale and are evicted.
  // `rmdir` cannot remove a gate that holds another contender's claim.
  await rm(claimPath, REMOVE_OPTIONS)
    .then(() => rmdir(gatePath))
    .catch(() => undefined)
}

/** Clears a gate whose holder crashed. Claim names are unique, so a newer claim is never removed. */
async function evictStaleGate(gatePath: string): Promise<void> {
  try {
    // List before checking the age: a gate that replaced the listed one reads as fresh.
    const names = await readdir(gatePath)
    if (!isOlderThan(await stat(gatePath), GATE_STALE_MS)) {
      return
    }
    for (const name of names) {
      await rm(join(gatePath, name), REMOVE_OPTIONS)
    }
    await rmdir(gatePath)
  } catch (error) {
    if (!isContentionError(error)) {
      throw error
    }
  }
}

/** Runs `run` under the gate, again while it returns null; null once `waitMs` has passed. */
async function withGate<T>(
  lockPath: string,
  waitMs: number,
  run: (claimPath: string) => Promise<T | null>
): Promise<T | null> {
  const gatePath = `${lockPath}.reclaim`
  const deadline = Date.now() + waitMs
  for (;;) {
    const claimPath = await tryEnterGate(gatePath)
    if (claimPath) {
      try {
        const result = await run(claimPath)
        if (result !== null) {
          return result
        }
      } finally {
        await leaveGate(gatePath, claimPath)
      }
    } else {
      await evictStaleGate(gatePath)
    }
    if (Date.now() >= deadline) {
      return null
    }
    await sleep(GATE_POLL_MS)
  }
}

/** Takes the lock directory away by moving it into the claim. A holder suspended until its claim
 *  was evicted has no destination left, so it cannot move the lock another contender now owns. */
async function moveIntoClaim(lockPath: string, claimPath: string): Promise<boolean> {
  try {
    await rename(lockPath, join(claimPath, 'lock'))
    return true
  } catch (error) {
    if (isContentionError(error)) {
      return false
    }
    throw error
  }
}

async function tryAcquireDirectory(lockPath: string, staleMs: number): Promise<boolean> {
  if (await tryCreateDirectory(lockPath)) {
    return true
  }
  const observed = await statIfPresent(lockPath)
  if (!observed) {
    // Released concurrently; try acquiring once more immediately.
    return tryCreateDirectory(lockPath)
  }
  if (!isOlderThan(observed, staleMs)) {
    return false
  }
  const reclaimed = await withGate(lockPath, GATE_WAIT_MS, async (claimPath) => {
    // Recheck: the lock may have been released, refreshed or reclaimed before the gate was ours.
    const current = await statIfPresent(lockPath)
    if (current && !isOlderThan(current, staleMs)) {
      return false
    }
    if (current && !(await moveIntoClaim(lockPath, claimPath))) {
      return null
    }
    return tryCreateDirectory(lockPath)
  })
  return reclaimed ?? false
}

/**
 * Acquire an atomic directory-based file lock (wire-compatible with proper-lockfile's
 * `<path>.lock` directory convention, including stale-mtime recovery and periodic refresh).
 */
export async function lock(
  filePath: string,
  options: FileLockOptions = {}
): Promise<FileLockRelease> {
  const lockPath = await resolveLockPath(filePath, options)
  const staleMs = Math.max(options.stale ?? DEFAULT_STALE_MS, MIN_STALE_MS)
  const updateMs = Math.min(
    Math.max(options.update ?? Math.floor(staleMs / 2), 1_000),
    Math.floor(staleMs / 2),
    MAX_TIMEOUT_MS
  )
  const retryConfig = normalizeRetries(options.retries)
  const startMs = Date.now()

  let acquired = false
  for (let attempt = 0; attempt <= retryConfig.retries; attempt += 1) {
    if (await tryAcquireDirectory(lockPath, staleMs)) {
      acquired = true
      break
    }
    if (attempt >= retryConfig.retries) {
      break
    }
    const elapsedMs = Date.now() - startMs
    const remainingMs = retryConfig.maxRetryTime - elapsedMs
    if (remainingMs <= 0) {
      break
    }
    const delayMs = Math.min(computeRetryDelay(attempt, retryConfig), remainingMs)
    if (delayMs > 0) {
      await sleep(delayMs)
    }
  }

  if (!acquired) {
    throw createLockError(`Lock file is already being held: ${lockPath}`, 'ELOCKED', filePath)
  }

  let released = false
  let compromised = false
  const initialStat = await stat(lockPath)
  let expectedMtimeMs = initialStat.mtimeMs
  let refreshTimer: ReturnType<typeof setTimeout> | undefined

  const stopRefresh = (): void => {
    if (refreshTimer !== undefined) {
      clearTimeout(refreshTimer)
      refreshTimer = undefined
    }
  }

  const markCompromised = (error: Error): void => {
    if (released || compromised) {
      return
    }
    compromised = true
    stopRefresh()
    options.onCompromised?.(error)
  }

  const refresh = async (): Promise<void> => {
    try {
      const refreshed = await withGate(lockPath, GATE_WAIT_MS, async () => {
        if (released) {
          return true
        }
        const current = await stat(lockPath)
        if (!sameLockDirectory(initialStat, current, expectedMtimeMs)) {
          markCompromised(
            createLockError(
              `Lock file at ${lockPath} was modified by another process`,
              'ECOMPROMISED',
              filePath
            )
          )
          return true
        }
        const now = new Date()
        await utimes(lockPath, now, now)
        expectedMtimeMs = (await stat(lockPath)).mtimeMs
        return true
      })
      // A busy gate is no evidence of loss, and a crashed holder's gate clears within its window.
      if (!refreshed && Date.now() - expectedMtimeMs > staleMs + GATE_STALE_MS) {
        throw new Error('timed out waiting for another process')
      }
      scheduleRefresh(refreshed ? updateMs : GATE_WAIT_MS)
    } catch (error) {
      const message =
        getErrorCode(error) === 'ENOENT'
          ? `Lock file at ${lockPath} was removed externally`
          : `Unable to refresh lock file at ${lockPath}: ${error instanceof Error ? error.message : String(error)}`
      markCompromised(createLockError(message, 'ECOMPROMISED', filePath))
    }
  }

  const scheduleRefresh = (delayMs: number): void => {
    if (released || compromised) {
      return
    }
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined
      void refresh()
    }, delayMs)
    refreshTimer.unref()
  }

  scheduleRefresh(updateMs)

  return async () => {
    if (released) {
      return
    }
    released = true
    stopRefresh()
    if (compromised) {
      return
    }
    const settled = await withGate(lockPath, GATE_RELEASE_WAIT_MS, async (claimPath) => {
      const current = await statIfPresent(lockPath)
      // Remove only the lock directory this release acquired; another contender may own the path.
      if (!current || !sameLockDirectory(initialStat, current, expectedMtimeMs)) {
        return true
      }
      return (await moveIntoClaim(lockPath, claimPath)) || null
    }).catch((error: unknown) => {
      // The directory holding the lock is gone, and the lock with it.
      if (getErrorCode(error) === 'ENOENT') {
        return true
      }
      throw error
    })
    if (!settled) {
      throw createLockError(
        `Timed out releasing ${lockPath}; it stays locked until it goes stale`,
        'ETIMEDOUT',
        filePath
      )
    }
  }
}
