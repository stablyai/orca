import {
  DEADLINE_PASSED,
  beforeDeadline,
  monotonicNow
} from '../../concurrency/deadline-settle-notifier'
import type { LibprocAddon } from './libproc-addon'
import type { ProcessQueryClient } from './process-query-client'
import {
  ProcessQueryError,
  isProcessQueryStalledError,
  isProcessQueryUnavailableError
} from './process-query-protocol'

// A chat's ownership check has 9s in all, so a hung start may only take a small part of it.
const START_PATIENCE_MS = 1_000
const RETRY_BROKEN_HELPER_MS = 5 * 60_000
const FAILURES_BEFORE_GIVING_UP = 3

type Lane = 'table' | 'path'

/**
 * Reads through `orca-process-query`, or through the built-in reader (`pty.node`, absent in Bun) while the helper is
 * broken. A read that stalls after the greeting never moves in process: the same dead mount would wedge this one.
 */
export function createHelperBackedReader(
  client: ProcessQueryClient,
  loadBuiltIn: () => LibprocAddon | null
): LibprocAddon {
  let broken = false
  let retryAt = 0
  let lastReported = ''
  const failures: Record<Lane, number> = { table: 0, path: 0 }

  const report = (line: string): void => {
    if (line !== lastReported) {
      lastReported = line
      console.warn(`[process-table] ${line}`)
    }
  }
  const mountStalled = (): boolean => client.isTableStalled?.() || client.isPathStalled?.() || false

  const giveUp = (error: ProcessQueryError): void => {
    broken = true
    retryAt = monotonicNow() + RETRY_BROKEN_HELPER_MS
    report(`using ${loadBuiltIn() ? 'the built-in reader' : 'ps'}: ${error.message}`)
  }

  const observed = async <T>(lane: Lane, pending: Promise<T>): Promise<T> => {
    try {
      const value = await pending
      failures[lane] = 0
      if (!broken) {
        report('using orca-process-query')
      }
      return value
    } catch (error) {
      if (error instanceof ProcessQueryError && !isProcessQueryStalledError(error) && !broken) {
        failures[lane] += 1
        if (isProcessQueryUnavailableError(error) || failures[lane] >= FAILURES_BEFORE_GIVING_UP) {
          giveUp(error)
        }
      }
      throw error
    }
  }

  /** In the background: no caller waits for a helper that failed before. */
  const retryWhenDue = (): void => {
    if (monotonicNow() < retryAt) {
      return
    }
    retryAt = monotonicNow() + RETRY_BROKEN_HELPER_MS
    client.readProcessTable({ command: false, pids: [process.pid] }).then(
      () => {
        broken = false
        failures.table = 0
        failures.path = 0
        report('using orca-process-query')
      },
      () => {}
    )
  }

  const read = async <T>(
    lane: Lane,
    startingSince: () => number | null,
    viaHelper: () => Promise<T>,
    viaBuiltIn: (reader: LibprocAddon) => Promise<T> | undefined
  ): Promise<T> => {
    const builtIn = (): Promise<T> | undefined => {
      const reader = loadBuiltIn()
      return reader ? viaBuiltIn(reader) : undefined
    }
    if (broken) {
      retryWhenDue()
      const instead = builtIn()
      if (instead) {
        return instead
      }
      throw new Error('orca-process-query unavailable')
    }
    const pending = observed(lane, viaHelper())
    try {
      const since = startingSince()
      if (since !== null) {
        const early = await beforeDeadline(pending, since + START_PATIENCE_MS)
        if (early !== DEADLINE_PASSED) {
          return early
        }
        const instead = startingSince() !== null && !mountStalled() ? builtIn() : undefined
        if (instead) {
          return await instead
        }
      }
      return await pending
    } catch (error) {
      const instead =
        error instanceof ProcessQueryError && !isProcessQueryStalledError(error) && !mountStalled()
          ? builtIn()
          : undefined
      if (instead) {
        return instead
      }
      throw error
    }
  }

  return {
    get isOutOfProcessHelper() {
      return !broken
    },
    isTableStalled: () => !broken && (client.isTableStalled?.() ?? false),
    isPathStalled: () => !broken && (client.isPathStalled?.() ?? false),
    isTableWarmingUp: () => !broken && (client.isTableWarmingUp?.() ?? false),
    isPathWarmingUp: () => !broken && (client.isPathWarmingUp?.() ?? false),
    readProcessTable: (query) =>
      read(
        'table',
        client.tableStartingSince,
        () => client.readProcessTable(query),
        (reader) => reader.readProcessTable(query)
      ),
    readProcessCwd: (pid) =>
      read(
        'path',
        client.pathStartingSince,
        () => client.readProcessCwd(pid),
        (reader) => reader.readProcessCwd?.(pid)
      ),
    readProcessPath: (pid) =>
      read(
        'path',
        client.pathStartingSince,
        () => client.readProcessPath(pid),
        (reader) => reader.readProcessPath?.(pid)
      ),
    // Only the helper can supply exact argv for foreground identity.
    readProcessArgv: (pid) =>
      read(
        'path',
        client.pathStartingSince,
        () => client.readProcessArgv(pid),
        () => Promise.resolve(null)
      )
  }
}
