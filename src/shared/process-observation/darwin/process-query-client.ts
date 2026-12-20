import { monotonicNow } from '../../concurrency/deadline-settle-notifier'
import type { LibprocAddon, LibprocProcessRow, LibprocQuery } from './libproc-addon'
import { resolveProcessQueryBinaryPath } from './process-query-binary-path'
import {
  OP_READ_CWD,
  OP_READ_PATH,
  ProcessQueryError,
  STATUS_NOT_FOUND,
  STATUS_OK,
  decodePathBody,
  decodeTableBody,
  encodeReadPathRequest,
  encodeReadTableRequest,
  isProcessQueryStalledError
} from './process-query-protocol'
import {
  createProcessQueryWorkerLane,
  type ProcessQueryWorkerLane
} from './process-query-worker-lane'

const TABLE_WATCHDOG_MS = 2_000
const PATH_WATCHDOG_MS = 1_000
const SCAN_QUARANTINE_MS = 30_000
const PATH_PID_QUARANTINE_MS = 60_000
const MAX_ABANDONED_TABLE_WORKERS = 2
const MAX_ABANDONED_PATH_WORKERS = 2

export type ProcessQueryClientOptions = {
  resolveBinaryPath?: () => Promise<string | null>
  tableWatchdogMs?: number
  pathWatchdogMs?: number
  maxAbandonedTable?: number
  maxAbandonedPath?: number
  helloTimeoutMs?: number
  idleExitMs?: number
}

export type ProcessQueryClient = LibprocAddon & {
  readProcessCwd: (pid: number) => Promise<string | null>
  readProcessPath: (pid: number) => Promise<string | null>
  abandonedCounts: () => { table: number; path: number }
  dispose: () => void
}

/**
 * Out-of-process macOS libproc/sysctl client backed by two lazy persistent
 * `orca-process-query` workers (`table` and `path`), with selection-based scan
 * quarantine and per-PID path quarantine so hung FUSE/NFS mounts cannot wedge
 * the host process or exhaust maxprocperuid.
 */
export function createProcessQueryClient(
  options: ProcessQueryClientOptions = {}
): ProcessQueryClient {
  const tableWatchdogMs = options.tableWatchdogMs ?? TABLE_WATCHDOG_MS
  const pathWatchdogMs = options.pathWatchdogMs ?? PATH_WATCHDOG_MS

  let cachedBinaryPath: Promise<string | null> | null = null
  const resolveBinaryPath = (): Promise<string | null> => {
    if (!cachedBinaryPath) {
      const resolver = options.resolveBinaryPath ?? resolveProcessQueryBinaryPath
      cachedBinaryPath = resolver().then((resolved) => {
        if (!resolved) {
          cachedBinaryPath = null
        }
        return resolved
      })
    }
    return cachedBinaryPath
  }

  const tableLane: ProcessQueryWorkerLane = createProcessQueryWorkerLane({
    name: 'table',
    resolveBinaryPath,
    maxAbandoned: options.maxAbandonedTable ?? MAX_ABANDONED_TABLE_WORKERS,
    helloTimeoutMs: options.helloTimeoutMs,
    idleExitMs: options.idleExitMs
  })

  const pathLane: ProcessQueryWorkerLane = createProcessQueryWorkerLane({
    name: 'path',
    resolveBinaryPath,
    maxAbandoned: options.maxAbandonedPath ?? MAX_ABANDONED_PATH_WORKERS,
    helloTimeoutMs: options.helloTimeoutMs,
    idleExitMs: options.idleExitMs
  })

  // XNU KERN_PROC_ALL/KERN_PROC_TTY wait on every process in proc_transwait, whereas
  // KERN_PROC_PID filters first. Quarantine whole-table/TTY scans after a scan stall
  // while keeping per-PID queries alive on a fresh worker.
  let scanQuarantinedUntil = Number.NEGATIVE_INFINITY
  const quarantinedPathPids = new Map<number, number>()

  const isScanQuery = (query: LibprocQuery): boolean => query.pids === undefined

  const readProcessTable = async (query: LibprocQuery): Promise<LibprocProcessRow[] | null> => {
    const scan = isScanQuery(query)
    if (scan && monotonicNow() < scanQuarantinedUntil) {
      throw new ProcessQueryError('stalled', 'process-query table scan quarantined after stall')
    }
    try {
      const response = await tableLane.request(
        (reqId) => encodeReadTableRequest(reqId, query),
        tableWatchdogMs
      )
      if (response.status === STATUS_NOT_FOUND) {
        return null
      }
      if (response.status !== STATUS_OK) {
        throw new ProcessQueryError('error', 'orca: process table sysctl failed')
      }
      return decodeTableBody(response.body)
    } catch (error) {
      if (scan && isProcessQueryStalledError(error)) {
        scanQuarantinedUntil = monotonicNow() + SCAN_QUARANTINE_MS
      }
      throw error
    }
  }

  const readPath = async (
    op: typeof OP_READ_CWD | typeof OP_READ_PATH,
    pid: number
  ): Promise<string | null> => {
    const now = monotonicNow()
    const until = quarantinedPathPids.get(pid)
    if (until !== undefined) {
      if (now < until) {
        throw new ProcessQueryError('stalled', `process-query path read quarantined for pid ${pid}`)
      }
      quarantinedPathPids.delete(pid)
    }
    try {
      const response = await pathLane.request(
        (reqId) => encodeReadPathRequest(reqId, op, pid),
        pathWatchdogMs
      )
      if (response.status === STATUS_NOT_FOUND) {
        return null
      }
      if (response.status !== STATUS_OK) {
        throw new ProcessQueryError('error', 'orca: process path lookup failed')
      }
      return decodePathBody(response.body)
    } catch (error) {
      if (isProcessQueryStalledError(error)) {
        quarantinedPathPids.set(pid, monotonicNow() + PATH_PID_QUARANTINE_MS)
        if (quarantinedPathPids.size > 256) {
          const oldest = quarantinedPathPids.keys().next().value
          if (oldest !== undefined) {
            quarantinedPathPids.delete(oldest)
          }
        }
      }
      throw error
    }
  }

  return {
    readProcessTable,
    readProcessCwd: (pid) => readPath(OP_READ_CWD, pid),
    readProcessPath: (pid) => readPath(OP_READ_PATH, pid),
    abandonedCounts: () => ({
      table: tableLane.abandonedCount(),
      path: pathLane.abandonedCount()
    }),
    dispose: () => {
      tableLane.dispose()
      pathLane.dispose()
      quarantinedPathPids.clear()
      cachedBinaryPath = null
    }
  }
}
