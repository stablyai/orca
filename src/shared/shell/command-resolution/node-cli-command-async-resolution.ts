import { AsyncLocalStorage } from 'node:async_hooks'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { PromiseSettlementWaiters } from '../../concurrency/promise-settlement-waiters'
import { runCliFsReadsAsync, type AsyncCliFsReadOptions, type CliFsReads } from './cli-fs-reads'
import {
  cliCommandLookup,
  cliInstallDirectories,
  cliRuntimePathPairing,
  executableCommandLookup,
  getExecutableNames,
  splitPath,
  type ResolveCommandOptions
} from './node-cli-command-resolution'

export type AsyncResolveCommandOptions = ResolveCommandOptions &
  AsyncCliFsReadOptions & {
    /** Partitions pass-scoped dedup so distinct caller modes (e.g. generic vs WSL opt-in) never share entries. */
    lookupScope?: string
  }

type PassLookupEntry<T> = {
  readonly controller: AbortController
  readonly waiters: PromiseSettlementWaiters<T>
  settled: boolean
}

type CliCommandLookupPass = {
  open: boolean
  cliEntries: Map<string, PassLookupEntry<string>>
  executableEntries: Map<string, PassLookupEntry<string | null>>
}

const activeLookupPass = new AsyncLocalStorage<CliCommandLookupPass>()

function abortErrorFor(signal?: AbortSignal): unknown {
  return signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError')
}

function lookupPassKey(commandName: string, options: AsyncResolveCommandOptions): string | null {
  if (options.installDirAllowed && !options.lookupScope) {
    return null
  }
  const platform = options.platform ?? process.platform
  const pathEnv = options.pathEnv ?? process.env.PATH ?? process.env.Path ?? null
  const homePath = options.homePath ?? homedir()
  return JSON.stringify([
    commandName,
    platform,
    pathEnv,
    homePath,
    Boolean(options.skipPathSearch),
    Boolean(options.installDirAllowed),
    Boolean(options.skipWindowsAppExecutionAliases),
    options.lookupScope ?? null
  ])
}

function createPassEntry<T>(
  entries: Map<string, PassLookupEntry<T>>,
  key: string,
  run: (signal: AbortSignal) => Promise<T>
): PassLookupEntry<T> {
  const controller = new AbortController()
  let entry!: PassLookupEntry<T>
  const promise = run(controller.signal).then(
    (value) => {
      entry.settled = true
      return value
    },
    (error) => {
      entry.settled = true
      if (entries.get(key) === entry) {
        entries.delete(key)
      }
      throw error
    }
  )
  entry = {
    controller,
    waiters: new PromiseSettlementWaiters(promise),
    settled: false
  }
  return entry
}

function runWithLookupPass<T>(
  entries: Map<string, PassLookupEntry<T>>,
  commandName: string,
  options: AsyncResolveCommandOptions,
  run: (signal?: AbortSignal) => Promise<T>
): Promise<T> {
  if (options.signal?.aborted) {
    return Promise.reject(abortErrorFor(options.signal))
  }
  const key = lookupPassKey(commandName, options)
  if (key === null) {
    return run(options.signal)
  }
  let existing = entries.get(key)
  if (existing && existing.controller.signal.aborted) {
    entries.delete(key)
    existing = undefined
  }
  const entry = existing ?? createPassEntry(entries, key, run)
  if (!existing) {
    entries.set(key, entry)
  }
  return entry.waiters.wait({
    signal: options.signal,
    createAbortError: () => abortErrorFor(options.signal),
    onAbandon: () => {
      if (!entry.settled && entry.waiters.waiterCount === 0 && !entry.controller.signal.aborted) {
        if (entries.get(key) === entry) {
          entries.delete(key)
        }
        entry.controller.abort(abortErrorFor(options.signal))
      }
    }
  })
}

/** Share identical CLI lookups within one availability refresh pass; nothing survives after `work` settles. */
export async function withCliCommandLookupPass<T>(work: () => Promise<T>): Promise<T> {
  const pass: CliCommandLookupPass = {
    open: true,
    cliEntries: new Map(),
    executableEntries: new Map()
  }
  try {
    return await activeLookupPass.run(pass, work)
  } finally {
    pass.open = false
    pass.cliEntries.clear()
    pass.executableEntries.clear()
  }
}

/** resolveCliCommand with every filesystem read off the event loop. */
export function resolveCliCommandAsync(
  commandName: string,
  options: AsyncResolveCommandOptions = {}
): Promise<string> {
  const pass = activeLookupPass.getStore()
  if (pass?.open) {
    return runWithLookupPass(pass.cliEntries, commandName, options, (signal) =>
      runCliFsReadsAsync(cliCommandLookup(commandName, options), { ...options, signal })
    )
  }
  return runCliFsReadsAsync(cliCommandLookup(commandName, options), options)
}

/** resolveExecutableCommand with every filesystem read off the event loop. */
export function resolveExecutableCommandAsync(
  command: string,
  options: AsyncResolveCommandOptions = {}
): Promise<string | null> {
  const pass = activeLookupPass.getStore()
  if (pass?.open) {
    return runWithLookupPass(pass.executableEntries, command, options, (signal) =>
      runCliFsReadsAsync(executableCommandLookup(command, options), { ...options, signal })
    )
  }
  return runCliFsReadsAsync(executableCommandLookup(command, options), options)
}

/** withCliRuntimeOnPath with every filesystem read off the event loop. */
export function withCliRuntimeOnPathAsync<T extends NodeJS.ProcessEnv>(
  commandPath: string,
  env: T,
  options: Pick<ResolveCommandOptions, 'platform'> & AsyncCliFsReadOptions = {}
): Promise<T> {
  return runCliFsReadsAsync(cliRuntimePathPairing(commandPath, env, options), options)
}

function* collectRunnableCandidates(
  platform: NodeJS.Platform,
  directories: string[],
  executableNames: string[],
  seen: Set<string>,
  found: string[]
): CliFsReads<void> {
  for (const directory of directories) {
    for (const executableName of executableNames) {
      const candidate = join(directory, executableName)
      const key = platform === 'win32' ? candidate.toLowerCase() : candidate
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      if ((yield { kind: 'runnable', platform, path: candidate }) === true) {
        found.push(candidate)
      }
    }
  }
}

/** Ordered, deduplicated runnable matches across PATH and install directories, off the event loop. */
export function resolveCliCommandCandidatesAsync(
  commandName: string,
  options: AsyncResolveCommandOptions = {}
): Promise<string[]> {
  return runCliFsReadsAsync(
    (function* (): CliFsReads<string[]> {
      const platform = options.platform ?? process.platform
      const names = getExecutableNames(platform, commandName)
      const pathEnv = options.pathEnv ?? process.env.PATH ?? process.env.Path ?? null
      const seen = new Set<string>()
      const found: string[] = []
      if (!options.skipPathSearch) {
        yield* collectRunnableCandidates(platform, splitPath(pathEnv, platform), names, seen, found)
      }
      const installDirs = (yield* cliInstallDirectories(
        platform,
        options.homePath ?? homedir()
      )).filter(options.installDirAllowed ?? (() => true))
      yield* collectRunnableCandidates(platform, installDirs, names, seen, found)
      return found
    })(),
    options
  )
}
