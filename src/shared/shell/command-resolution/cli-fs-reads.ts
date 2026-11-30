import { accessSync, constants, readFileSync, readdirSync, statSync } from 'node:fs'
import { access, readdir, readFile, stat } from 'node:fs/promises'
import {
  hasNativeExecutableMagic,
  isNativeExecutable,
  NATIVE_EXECUTABLE_HEAD_BYTES,
  readFileHead
} from '../launch/cli-runtime-pairing-inputs'
import { isRunnableWindowsAppExecutionAlias } from './windows-app-execution-alias'

/** One filesystem read a CLI lookup needs; lookups yield these so sync and async callers share one walk. */
export type CliFsRead =
  | { kind: 'runnable'; platform: NodeJS.Platform; path: string }
  /** A regular file's contents, else null. */
  | { kind: 'file'; path: string }
  /** Subdirectory names, else null. */
  | { kind: 'dirs'; path: string }
  /** Whether the file is a compiled binary rather than a script. */
  | { kind: 'native'; path: string }
export type CliFsReadResult = boolean | string | string[] | null
export type CliFsReads<T> = Generator<CliFsRead, T, CliFsReadResult>

/** Skips the WindowsApps alias fallback on purpose to avoid sync I/O, so sync resolvers keep walking PATH and may pick a later binary than async ones. */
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
  candidate: string
): Promise<boolean> {
  try {
    if (!(await stat(candidate)).isFile()) {
      return false
    }
    if (platform !== 'win32') {
      await access(candidate, constants.X_OK)
    }
    return true
  } catch (error) {
    return platform === 'win32' ? isRunnableWindowsAppExecutionAlias(candidate, error) : false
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
    }
  } catch {
    return null
  }
}

const MAX_ASYNC_FILE_READ_BYTES = 1024 * 1024

async function isNativeExecutableAsync(path: string): Promise<boolean> {
  return hasNativeExecutableMagic(await readFileHead(path, NATIVE_EXECUTABLE_HEAD_BYTES))
}

async function readAsync(read: CliFsRead): Promise<CliFsReadResult> {
  try {
    switch (read.kind) {
      case 'runnable':
        return await isRunnableCommandAsync(read.platform, read.path)
      case 'file': {
        const info = await stat(read.path)
        // Lookups read small launcher scripts; a huge file is not one.
        return info.isFile() && info.size <= MAX_ASYNC_FILE_READ_BYTES
          ? await readFile(read.path, 'utf8')
          : null
      }
      case 'dirs':
        return (await readdir(read.path, { withFileTypes: true }))
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name)
      case 'native':
        return await isNativeExecutableAsync(read.path)
    }
  } catch {
    return null
  }
}

// Set only for the length of one synchronous pass (see resolveWithAsyncCliFsReads); nothing awaits inside it.
let answerSyncRead: ((read: CliFsRead) => CliFsReadResult) | null = null

export function runCliFsReadsSync<T>(reads: CliFsReads<T>): T {
  let step = reads.next()
  while (!step.done) {
    step = reads.next(answerSyncRead ? answerSyncRead(step.value) : readSync(step.value))
  }
  return step.value
}

export async function runCliFsReadsAsync<T>(
  reads: CliFsReads<T>,
  signal?: AbortSignal
): Promise<T> {
  let step = reads.next()
  while (!step.done) {
    signal?.throwIfAborted()
    step = reads.next(await readAsync(step.value))
  }
  return step.value
}

const MAX_REPLAY_PASSES = 64

function cliFsReadKey(read: CliFsRead): string {
  return read.kind === 'runnable'
    ? `runnable\0${read.platform}\0${read.path}`
    : `${read.kind}\0${read.path}`
}

// A read not yet answered is assumed to miss; the pass is then rerun with its real answer.
function missingAnswer(read: CliFsRead): CliFsReadResult {
  return read.kind === 'runnable' || read.kind === 'native' ? false : null
}

/**
 * Runs a synchronous resolver with every CLI filesystem read it makes answered by an async read,
 * so it blocks no thread. A pass assumes each unanswered read misses; its unanswered reads are then
 * read one at a time in the order it asked them, up to the first that doesn't miss, and the pass
 * reruns until it asks nothing new. That issues the reads the synchronous walk would, in its order.
 * `resolve` must not await.
 */
export async function resolveWithAsyncCliFsReads<T>(
  resolve: () => T,
  signal?: AbortSignal
): Promise<T> {
  const answers = new Map<string, CliFsReadResult>()
  for (let pass = 0; pass < MAX_REPLAY_PASSES; pass += 1) {
    const unanswered: CliFsRead[] = []
    const asked = new Set<string>()
    const previous = answerSyncRead
    answerSyncRead = (read) => {
      const key = cliFsReadKey(read)
      if (answers.has(key)) {
        return answers.get(key) ?? null
      }
      if (!asked.has(key)) {
        asked.add(key)
        unanswered.push(read)
      }
      return missingAnswer(read)
    }
    let outcome: { value: T } | { error: unknown }
    try {
      outcome = { value: resolve() }
    } catch (error) {
      outcome = { error }
    } finally {
      answerSyncRead = previous
    }
    if (unanswered.length === 0) {
      if ('error' in outcome) {
        throw outcome.error
      }
      return outcome.value
    }
    for (const read of unanswered) {
      signal?.throwIfAborted()
      const answer = await readAsync(read)
      answers.set(cliFsReadKey(read), answer)
      if (answer !== missingAnswer(read)) {
        break
      }
    }
    signal?.throwIfAborted()
  }
  throw new Error('CLI lookup did not settle')
}
