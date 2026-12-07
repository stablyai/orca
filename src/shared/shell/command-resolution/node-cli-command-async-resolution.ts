import { AsyncLocalStorage } from 'node:async_hooks'
import { homedir } from 'node:os'
import { PromiseSettlementWaiters } from '../../concurrency/promise-settlement-waiters'
import { runCliFsReadsAsync, type AsyncCliFsReadOptions } from './cli-fs-reads'
import {
  cliCommandLookup,
  cliRuntimePathPairing,
  executableCommandLookup,
  type ResolveCommandOptions
} from './node-cli-command-resolution'
import { readWindowsAppDataEnv } from './windows-roaming-npm-dirs'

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

function snapshotAsyncOptions(options: AsyncResolveCommandOptions): AsyncResolveCommandOptions {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32' || options.appDataEnv !== undefined) {
    return options
  }
  return {
    ...options,
    appDataEnv: readWindowsAppDataEnv(options.appDataEnv)
  }
}

function lookupPassKey(commandName: string, options: AsyncResolveCommandOptions): string | null {
  if (options.installDirAllowed && !options.lookupScope) {
    return null
  }
  const platform = options.platform ?? process.platform
  const pathEnv = options.pathEnv ?? process.env.PATH ?? process.env.Path ?? null
  const homePath = options.homePath ?? homedir()
  const appDataEnv = platform === 'win32' ? readWindowsAppDataEnv(options.appDataEnv) : null
  return JSON.stringify([
    commandName,
    platform,
    pathEnv,
    homePath,
    appDataEnv,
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
  const snapshot = snapshotAsyncOptions(options)
  const pass = activeLookupPass.getStore()
  if (pass?.open) {
    return runWithLookupPass(pass.cliEntries, commandName, snapshot, (signal) =>
      runCliFsReadsAsync(cliCommandLookup(commandName, snapshot), { ...snapshot, signal })
    )
  }
  return runCliFsReadsAsync(cliCommandLookup(commandName, snapshot), snapshot)
}

/** resolveExecutableCommand with every filesystem read off the event loop. */
export function resolveExecutableCommandAsync(
  command: string,
  options: AsyncResolveCommandOptions = {}
): Promise<string | null> {
  const snapshot = snapshotAsyncOptions(options)
  const pass = activeLookupPass.getStore()
  if (pass?.open) {
    return runWithLookupPass(pass.executableEntries, command, snapshot, (signal) =>
      runCliFsReadsAsync(executableCommandLookup(command, snapshot), { ...snapshot, signal })
    )
  }
  return runCliFsReadsAsync(executableCommandLookup(command, snapshot), snapshot)
}

/** withCliRuntimeOnPath with every filesystem read off the event loop. */
export function withCliRuntimeOnPathAsync<T extends NodeJS.ProcessEnv>(
  commandPath: string,
  env: T,
  options: Pick<ResolveCommandOptions, 'platform'> & AsyncCliFsReadOptions = {}
): Promise<T> {
  return runCliFsReadsAsync(cliRuntimePathPairing(commandPath, env, options), options)
}
