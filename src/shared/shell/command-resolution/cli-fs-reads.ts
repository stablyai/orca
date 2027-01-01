import { accessSync, constants, readFileSync, readdirSync, statSync } from 'node:fs'
import { access, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { isDefinitiveAbsence } from '../../errors/definitive-filesystem-absence'
import {
  hasNativeExecutableMagic,
  isNativeExecutable,
  NATIVE_EXECUTABLE_HEAD_BYTES,
  readExecutableInterpreterAsync,
  readExecutableInterpreterSync,
  readFileHead
} from '../launch/cli-runtime-pairing-inputs'
import { isRunnableWindowsAppExecutionAlias } from './windows-app-execution-alias'
import {
  peekCodexAppBinDirectoriesCached,
  readCodexAppBinDirectoriesAsync,
  readCodexAppBinDirectoriesSync
} from './codex-app-launcher'

/** One filesystem read a CLI lookup needs; lookups yield these so sync and async callers share one walk. */
type CliFsRead =
  | { kind: 'runnable'; platform: NodeJS.Platform; path: string }
  /** The path with every symlink followed, else null; sync walks never look for `agy`, so they skip it. */
  | { kind: 'realpath'; path: string }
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

export type AsyncCliFsReadOptions = {
  signal?: AbortSignal
  /** Preserve synchronous resolver precedence when moving an existing caller off-thread. */
  skipWindowsAppExecutionAliases?: boolean
  /** Passive revalidation must reuse cached Windows Codex app dirs without spawning reg.exe. */
  useCachedCodexAppDirs?: boolean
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
  } catch {
    return false
  }
  const interpreter = readExecutableInterpreterSync(candidate)
  if (interpreter === null) {
    return true
  }
  try {
    accessSync(interpreter, constants.F_OK)
    return true
  } catch (error) {
    return !isDefinitiveAbsence(error)
  }
}

export async function isRunnableCommandAsync(
  platform: NodeJS.Platform,
  candidate: string,
  { signal, skipWindowsAppExecutionAliases }: AsyncCliFsReadOptions = {}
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
  if (platform === 'win32') {
    return true
  }
  signal?.throwIfAborted()
  const interpreter = await readExecutableInterpreterAsync(candidate, signal)
  if (interpreter === null) {
    return true
  }
  signal?.throwIfAborted()
  try {
    await access(interpreter, constants.F_OK)
    return true
  } catch (error) {
    if (signal?.aborted) {
      throw signal.reason ?? error
    }
    return !isDefinitiveAbsence(error)
  }
}

function readSync(read: CliFsRead): CliFsReadResult {
  try {
    switch (read.kind) {
      case 'runnable':
        return isRunnableCommand(read.platform, read.path)
      case 'realpath':
        return null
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

async function readAsync(
  read: CliFsRead,
  options: AsyncCliFsReadOptions,
  pathAllowed?: (path: string) => boolean
): Promise<CliFsReadResult> {
  const { signal } = options
  signal?.throwIfAborted()
  try {
    switch (read.kind) {
      case 'runnable':
        if (pathAllowed && !pathAllowed(read.path)) {
          return false
        }
        if (!(await isRunnableCommandAsync(read.platform, read.path, options))) {
          return false
        }
        signal?.throwIfAborted()
        return !pathAllowed || pathAllowed(await realpath(read.path))
      case 'realpath':
        return await realpath(read.path)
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
  options: AsyncCliFsReadOptions = {},
  pathAllowed?: (path: string) => boolean
): Promise<T> {
  const { signal } = options
  signal?.throwIfAborted()
  let step = reads.next()
  while (!step.done) {
    signal?.throwIfAborted()
    const result = await readAsync(step.value, options, pathAllowed)
    signal?.throwIfAborted()
    step = reads.next(result)
  }
  return step.value
}
