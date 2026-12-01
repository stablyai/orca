import { homedir } from 'node:os'
import { runCliFsReadsAsync } from './cli-fs-reads'
import {
  cliCommandPathLookup,
  cliRuntimePathPairing,
  executableCommandLookup,
  type ResolveCommandOptions
} from './node-cli-command-resolution'

/** How long a missing-CLI lookup avoids repeating identical PATH scans before noticing a new install. */
export const MISSING_CLI_CACHE_TTL_MS = 30_000
const MISSING_CLI_CACHE_LIMIT = 64

type InFlightLookup = {
  controller: AbortController
  waiters: number
  done: boolean
  promise: Promise<string | null>
}

const missingCliCache = new Map<string, number>()
const inFlightLookups = new Map<string, InFlightLookup>()

function cacheKeyFor(commandName: string, options: ResolveCommandOptions): string | null {
  if (options.cacheNotFound === false) {
    return null
  }
  if (options.installDirAllowed && options.notFoundCacheScope === undefined) {
    return null
  }
  const platform = options.platform ?? process.platform
  const pathEnv = options.pathEnv ?? process.env.PATH ?? process.env.Path ?? ''
  const homePath = options.homePath ?? homedir()
  return [
    commandName,
    platform,
    pathEnv,
    homePath,
    options.skipPathSearch ? '1' : '0',
    options.notFoundCacheScope ?? ''
  ].join('\0')
}

function isCachedMissing(key: string): boolean {
  const cachedAt = missingCliCache.get(key)
  if (cachedAt === undefined) {
    return false
  }
  if (Date.now() - cachedAt < MISSING_CLI_CACHE_TTL_MS) {
    return true
  }
  missingCliCache.delete(key)
  return false
}

function rememberMissing(key: string): void {
  const now = Date.now()
  missingCliCache.delete(key)
  if (missingCliCache.size >= MISSING_CLI_CACHE_LIMIT) {
    for (const [entryKey, cachedAt] of missingCliCache) {
      if (now - cachedAt >= MISSING_CLI_CACHE_TTL_MS) {
        missingCliCache.delete(entryKey)
      }
    }
    if (missingCliCache.size >= MISSING_CLI_CACHE_LIMIT) {
      const oldest = missingCliCache.keys().next().value
      if (oldest !== undefined) {
        missingCliCache.delete(oldest)
      }
    }
  }
  missingCliCache.set(key, now)
}

function joinInFlightLookup(
  entry: InFlightLookup,
  callerSignal?: AbortSignal
): Promise<string | null> {
  entry.waiters += 1
  return new Promise<string | null>((resolve, reject) => {
    let settled = false
    const onAbort = (): void => {
      if (settled) {
        return
      }
      settled = true
      callerSignal?.removeEventListener('abort', onAbort)
      entry.waiters -= 1
      if (entry.waiters === 0 && !entry.done && !entry.controller.signal.aborted) {
        entry.controller.abort(callerSignal?.reason)
      }
      reject(callerSignal?.reason ?? new DOMException('Aborted', 'AbortError'))
    }
    if (callerSignal) {
      if (callerSignal.aborted) {
        onAbort()
        return
      }
      callerSignal.addEventListener('abort', onAbort, { once: true })
    }
    entry.promise.then(
      (value) => {
        if (!settled) {
          settled = true
          callerSignal?.removeEventListener('abort', onAbort)
          entry.waiters -= 1
          resolve(value)
        }
      },
      (error) => {
        if (!settled) {
          settled = true
          callerSignal?.removeEventListener('abort', onAbort)
          entry.waiters -= 1
          reject(error)
        }
      }
    )
  })
}

/** resolveCliCommand with every filesystem read off the event loop, deduplicating concurrent misses and caching only negative not-found results. */
export async function resolveCliCommandAsync(
  commandName: string,
  options: ResolveCommandOptions = {}
): Promise<string> {
  options.signal?.throwIfAborted()
  const key = cacheKeyFor(commandName, options)
  if (key === null) {
    const found = await runCliFsReadsAsync(
      cliCommandPathLookup(commandName, options),
      options.signal
    )
    return found ?? commandName
  }
  if (isCachedMissing(key)) {
    return commandName
  }
  let entry = inFlightLookups.get(key)
  if (!entry) {
    const controller = new AbortController()
    const created: InFlightLookup = {
      controller,
      waiters: 0,
      done: false,
      promise: Promise.resolve(null)
    }
    created.promise = runCliFsReadsAsync(
      cliCommandPathLookup(commandName, options),
      controller.signal
    )
      .then((found) => {
        if (found === null) {
          if (!controller.signal.aborted) {
            rememberMissing(key)
          }
        } else {
          missingCliCache.delete(key)
        }
        return found
      })
      .finally(() => {
        created.done = true
        if (inFlightLookups.get(key) === created) {
          inFlightLookups.delete(key)
        }
      })
    void created.promise.catch(() => undefined)
    inFlightLookups.set(key, created)
    entry = created
  }
  return (await joinInFlightLookup(entry, options.signal)) ?? commandName
}

/** resolveExecutableCommand with every filesystem read off the event loop. */
export function resolveExecutableCommandAsync(
  command: string,
  options: ResolveCommandOptions = {}
): Promise<string | null> {
  return runCliFsReadsAsync(executableCommandLookup(command, options), options.signal)
}

/** withCliRuntimeOnPath with every filesystem read off the event loop. */
export function withCliRuntimeOnPathAsync<T extends NodeJS.ProcessEnv>(
  commandPath: string,
  env: T,
  options: Pick<ResolveCommandOptions, 'platform' | 'signal'> = {}
): Promise<T> {
  return runCliFsReadsAsync(cliRuntimePathPairing(commandPath, env, options), options.signal)
}

export function resetMissingCliCacheForTest(): void {
  missingCliCache.clear()
  for (const entry of inFlightLookups.values()) {
    entry.controller.abort()
  }
  inFlightLookups.clear()
}
