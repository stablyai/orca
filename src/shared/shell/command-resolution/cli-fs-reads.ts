import { accessSync, constants, readFileSync, readdirSync, statSync } from 'node:fs'
import { access, readdir, readFile, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { waitForPromiseWithSignal } from '../../concurrency/abort-signal-reason'
import {
  hasNativeExecutableMagic,
  isNativeExecutable,
  NATIVE_EXECUTABLE_HEAD_BYTES,
  readFileHead
} from '../launch/cli-runtime-pairing-inputs'
import { isRunnableWindowsAppExecutionAlias } from './windows-app-execution-alias'
import {
  peekCodexAppBinDirectoriesCached,
  readCodexAppBinDirectoriesAsync,
  readCodexAppBinDirectoriesSync
} from './codex-app-launcher'

/** One filesystem read a CLI lookup needs; lookups yield these so sync and async callers share one walk. */
export type CliFsRead =
  | { kind: 'runnable'; platform: NodeJS.Platform; path: string }
  /** A regular file's contents, else null. */
  | { kind: 'file'; path: string }
  /** Subdirectory names, else null. */
  | { kind: 'dirs'; path: string }
  /** Whether the file is a compiled binary rather than a script. */
  | { kind: 'native'; path: string }
  /** Desktop-app bundled Codex CLI directories, resolved only after PATH and standalone installs miss. */
  | { kind: 'codex-app-dirs'; platform: NodeJS.Platform; homePath: string }
export type CliFsReadResult = boolean | string | string[] | null
export type CliFsReads<T> = Generator<CliFsRead, T, CliFsReadResult>

/** Skips folders that never answer, such as a dead network mount, so one walk can't hold every
 *  filesystem thread. Agent lists and health checks pass one. A launch never does: a program in a
 *  slow folder would read as missing. */
export type SilentFolderGuard = {
  /** The read's answer, or null when its folder or the read itself stays silent. */
  read(folder: string, key: string, read: () => Promise<CliFsReadResult>): Promise<CliFsReadResult>
  /** Something went unanswered, so what was not found may only be unreachable. */
  readonly sawSilence: boolean
}

export type AsyncCliFsReadOptions = {
  signal?: AbortSignal
  /** Preserve synchronous resolver precedence when moving an existing caller off-thread. */
  skipWindowsAppExecutionAliases?: boolean
  /** Passive revalidation must reuse cached Windows Codex app dirs without spawning reg.exe. */
  useCachedCodexAppDirs?: boolean
  silentFolders?: SilentFolderGuard
}

/** Sync resolvers skip the WindowsApps alias fallback because it would add synchronous I/O. */
export function isRunnableCommand(platform: NodeJS.Platform, candidate: string): boolean {
  try {
    if (!statSync(candidate).isFile()) {
      return false
    }
    if (platform === 'win32') {
      return true
    }
    // Skip nonexecutables/placeholders now so GUI probing reaches a runnable CLI instead of later EACCES/EISDIR.
    accessSync(candidate, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export async function isRunnableCommandAsync(
  platform: NodeJS.Platform,
  candidate: string,
  options: AsyncCliFsReadOptions = {}
): Promise<boolean> {
  options.signal?.throwIfAborted()
  // Other walks may share this read, so an abort ends only this caller's wait.
  const read = readAsync({ kind: 'runnable', platform, path: candidate }, options)
  return (await waitForPromiseWithSignal(read, options.signal)) === true
}

async function statRunnableCommand(
  platform: NodeJS.Platform,
  candidate: string,
  { signal, skipWindowsAppExecutionAliases }: AsyncCliFsReadOptions
): Promise<boolean> {
  signal?.throwIfAborted()
  try {
    if (!(await stat(candidate)).isFile()) {
      return false
    }
    if (platform !== 'win32') {
      signal?.throwIfAborted()
      await access(candidate, constants.X_OK)
    }
    return true
  } catch (error) {
    if (signal?.aborted) {
      throw signal.reason ?? error
    }
    return (
      platform === 'win32' &&
      !skipWindowsAppExecutionAliases &&
      isRunnableWindowsAppExecutionAlias(candidate, error)
    )
  }
}

function readSync(read: CliFsRead): CliFsReadResult {
  try {
    switch (read.kind) {
      case 'runnable':
        return isRunnableCommand(read.platform, read.path)
      case 'file':
        return statSync(read.path).isFile() ? readFileSync(read.path, 'utf8') : null
      case 'dirs':
        return readdirSync(read.path, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name)
      case 'native':
        return isNativeExecutable(read.path)
      case 'codex-app-dirs':
        return readCodexAppBinDirectoriesSync(read.platform, read.homePath)
    }
  } catch {
    return null
  }
}

async function isNativeExecutableAsync(path: string): Promise<boolean> {
  return hasNativeExecutableMagic(await readFileHead(path, NATIVE_EXECUTABLE_HEAD_BYTES))
}

function readAsync(read: CliFsRead, options: AsyncCliFsReadOptions): Promise<CliFsReadResult> {
  const { silentFolders, skipWindowsAppExecutionAliases } = options
  if (!silentFolders || read.kind === 'codex-app-dirs') {
    return readUnguarded(read, options)
  }
  const kind =
    read.kind === 'runnable'
      ? `${read.kind}:${read.platform}:${skipWindowsAppExecutionAliases === true}`
      : read.kind
  // Other walks may share this read, so one caller's abort must not end it.
  return silentFolders.read(
    read.kind === 'dirs' ? read.path : dirname(read.path),
    `${kind}:${read.path}`,
    () => readUnguarded(read, { ...options, signal: undefined })
  )
}

async function readUnguarded(
  read: CliFsRead,
  options: AsyncCliFsReadOptions
): Promise<CliFsReadResult> {
  const { signal } = options
  signal?.throwIfAborted()
  try {
    switch (read.kind) {
      case 'runnable':
        return await statRunnableCommand(read.platform, read.path, options)
      case 'file': {
        if (!(await stat(read.path)).isFile()) {
          return null
        }
        signal?.throwIfAborted()
        return await readFile(read.path, { encoding: 'utf8', ...(signal ? { signal } : {}) })
      }
      case 'dirs':
        return (await readdir(read.path, { withFileTypes: true }))
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name)
      case 'native':
        return await isNativeExecutableAsync(read.path)
      case 'codex-app-dirs': {
        if (options.useCachedCodexAppDirs && read.platform === 'win32') {
          const cached = peekCodexAppBinDirectoriesCached(read.platform, read.homePath)
          if (cached !== undefined) {
            return cached
          }
        }
        return await readCodexAppBinDirectoriesAsync(read.platform, read.homePath, { signal })
      }
    }
  } catch (error) {
    if (signal?.aborted) {
      throw signal.reason ?? error
    }
    return null
  }
}

export function runCliFsReadsSync<T>(reads: CliFsReads<T>): T {
  let step = reads.next()
  while (!step.done) {
    step = reads.next(readSync(step.value))
  }
  return step.value
}

export async function runCliFsReadsAsync<T>(
  reads: CliFsReads<T>,
  options: AsyncCliFsReadOptions = {}
): Promise<T> {
  const { signal } = options
  signal?.throwIfAborted()
  let step = reads.next()
  while (!step.done) {
    signal?.throwIfAborted()
    const result = await readAsync(step.value, options)
    signal?.throwIfAborted()
    step = reads.next(result)
  }
  return step.value
}
