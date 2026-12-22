import type { privateDirectoryLock } from './private-directory-lock'
import { mkdir, realpath, rm, stat, utimes } from 'node:fs/promises'

export type FileLockRetryOptions = {
  retries?: number
  factor?: number
  minTimeout?: number
  maxTimeout?: number
  randomize?: boolean
  maxRetryTime?: number
}

export type FileLockOptions = {
  guard?: (lockPath: string) => ReturnType<typeof privateDirectoryLock>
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

async function tryAcquireDirectory(
  lockPath: string,
  staleMs: number,
  guard?: ReturnType<typeof privateDirectoryLock>
): Promise<boolean> {
  const acquire = guard ? () => guard.acquire(staleMs) : () => mkdir(lockPath)
  try {
    await acquire()
    return true
  } catch (error) {
    const code = getErrorCode(error)
    const isContention = code === 'EEXIST' || (process.platform === 'win32' && code === 'EPERM')
    if (!isContention) {
      throw error
    }
  }

  let info
  try {
    if (guard && !(await guard.stale(staleMs))) {
      return false
    }
    info = guard ? undefined : await stat(lockPath)
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') {
      // Released concurrently; try acquiring once more immediately.
      try {
        await acquire()
        return true
      } catch (retryError) {
        const retryCode = getErrorCode(retryError)
        if (retryCode === 'EEXIST' || (process.platform === 'win32' && retryCode === 'EPERM')) {
          return false
        }
        throw retryError
      }
    }
    throw error
  }

  if (info) {
    if (Date.now() - info.mtimeMs <= staleMs) {
      return false
    }
    await rm(lockPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 })
  }
  try {
    await acquire()
    return true
  } catch (error) {
    const code = getErrorCode(error)
    if (code === 'EEXIST' || (process.platform === 'win32' && code === 'EPERM')) {
      return false
    }
    throw error
  }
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

  const guard = options.guard?.(lockPath)
  let acquired = false
  for (let attempt = 0; attempt <= retryConfig.retries; attempt += 1) {
    if (await tryAcquireDirectory(lockPath, staleMs, guard)) {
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
  const initialStat = guard ? guard.initial() : await stat(lockPath)
  let expectedMtimeMs = initialStat.mtimeMs
  const initialIno = process.platform === 'win32' ? 0 : initialStat.ino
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

  const scheduleRefresh = (): void => {
    if (released || compromised) {
      return
    }
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined
      if (released || compromised) {
        return
      }
      void (async () => {
        try {
          const current = guard ? await guard.stat() : await stat(lockPath)
          const inoChanged = initialIno > 0 && current.ino > 0 && current.ino !== initialIno
          const mtimeUnexpected = Math.abs(current.mtimeMs - expectedMtimeMs) > MTIME_TOLERANCE_MS
          if (inoChanged || mtimeUnexpected) {
            markCompromised(
              createLockError(
                `Lock file at ${lockPath} was modified by another process`,
                'ECOMPROMISED',
                filePath
              )
            )
            return
          }
          const now = new Date()
          if (released) {
            return
          }
          if (guard) {
            expectedMtimeMs = (await guard.refresh(now)).mtimeMs
          } else {
            await utimes(lockPath, now, now)
            expectedMtimeMs = (await stat(lockPath)).mtimeMs
          }
          scheduleRefresh()
        } catch (error) {
          const message =
            getErrorCode(error) === 'ENOENT'
              ? `Lock file at ${lockPath} was removed externally`
              : `Unable to refresh lock file at ${lockPath}: ${error instanceof Error ? error.message : String(error)}`
          markCompromised(createLockError(message, 'ECOMPROMISED', filePath))
        }
      })()
    }, updateMs)
    refreshTimer.unref()
  }

  scheduleRefresh()

  return async () => {
    if (released) {
      return
    }
    released = true
    stopRefresh()
    if (compromised) {
      return guard?.release().catch(() => {})
    }
    if (guard) {
      return guard.release()
    }
    await rm(lockPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 })
  }
}
