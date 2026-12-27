import { monotonicNow } from '../../concurrency/deadline-settle-notifier'
import type { LibprocAddon, LibprocProcessRow, LibprocQuery } from './libproc-addon'
import { resolveProcessQueryBinaryPath } from './process-query-binary-path'
import {
  OP_READ_CWD,
  OP_READ_PATH,
  ProcessQueryError,
  STATUS_NOT_FOUND,
  STATUS_OK,
  decodeArgvBody,
  decodePathBody,
  decodeTableBody,
  encodeReadArgvRequest,
  encodeReadPathRequest,
  encodeReadTableRequest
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
  readProcessArgv: (pid: number) => Promise<readonly string[] | null>
  abandonedCounts: () => { table: number; path: number }
  dispose: () => void
}

/**
 * Out-of-process macOS libproc/sysctl client backed by two lazy persistent
 * `orca-process-query` workers (`table` and `path`), with selection-based scan
 * quarantine (checked at dispatch so queued scans cannot bypass it) and per-PID
 * path quarantine so hung FUSE/NFS mounts cannot wedge the host process.
 */
export function createProcessQueryClient(
  options: ProcessQueryClientOptions = {}
): ProcessQueryClient {
  const tableWatchdogMs = options.tableWatchdogMs ?? TABLE_WATCHDOG_MS
  const pathWatchdogMs = options.pathWatchdogMs ?? PATH_WATCHDOG_MS
  const maxAbandonedTable = options.maxAbandonedTable ?? MAX_ABANDONED_TABLE_WORKERS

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
    maxAbandoned: maxAbandonedTable,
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
  // KERN_PROC_PID filters first. Quarantine scans on stall AND reserve the last orphan
  // slot exclusively for per-PID queries so sustained hangs never kill identity proofs.
  let scanQuarantinedUntil = Number.NEGATIVE_INFINITY
  const quarantinedPathPids = new Map<number, number>()

  const isScanQuery = (query: LibprocQuery): boolean => query.pids === undefined

  const assertScanAllowed = (): void => {
    if (monotonicNow() < scanQuarantinedUntil) {
      throw new ProcessQueryError('stalled', 'process-query table scan quarantined after stall')
    }
    if (maxAbandonedTable > 1 && tableLane.abandonedCount() >= maxAbandonedTable - 1) {
      throw new ProcessQueryError(
        'stalled',
        'process-query table scan paused to reserve remaining slot for per-PID reads',
        { atOrphanCap: true }
      )
    }
  }

  const assertPathAllowed = (pid: number): void => {
    const until = quarantinedPathPids.get(pid)
    if (until !== undefined) {
      if (monotonicNow() < until) {
        throw new ProcessQueryError('stalled', `process-query path read quarantined for pid ${pid}`)
      }
      quarantinedPathPids.delete(pid)
    }
  }

  const quarantinePathPid = (pid: number): void => {
    quarantinedPathPids.set(pid, monotonicNow() + PATH_PID_QUARANTINE_MS)
    if (quarantinedPathPids.size > 256) {
      const oldest = quarantinedPathPids.keys().next().value
      if (oldest !== undefined) {
        quarantinedPathPids.delete(oldest)
      }
    }
  }

  const hasQuarantinedPathPid = (): boolean => {
    const now = monotonicNow()
    for (const [pid, until] of quarantinedPathPids) {
      if (now < until) {
        return true
      }
      quarantinedPathPids.delete(pid)
    }
    return false
  }

  const readProcessTable = async (query: LibprocQuery): Promise<LibprocProcessRow[] | null> => {
    const scan = isScanQuery(query)
    if (scan) {
      assertScanAllowed()
    }
    const response = await tableLane.request(
      (reqId) => encodeReadTableRequest(reqId, query),
      tableWatchdogMs,
      scan
        ? {
            beforeDispatch: assertScanAllowed,
            onStall: () => {
              scanQuarantinedUntil = monotonicNow() + SCAN_QUARANTINE_MS
            }
          }
        : undefined
    )
    if (response.status === STATUS_NOT_FOUND) {
      return null
    }
    if (response.status !== STATUS_OK) {
      throw new ProcessQueryError('error', 'orca: process table sysctl failed')
    }
    return decodeTableBody(response.body)
  }

  const readPath = async (
    op: typeof OP_READ_CWD | typeof OP_READ_PATH,
    pid: number
  ): Promise<string | null> => {
    assertPathAllowed(pid)
    const response = await pathLane.request(
      (reqId) => encodeReadPathRequest(reqId, op, pid),
      pathWatchdogMs,
      {
        beforeDispatch: () => assertPathAllowed(pid),
        onStall: () => quarantinePathPid(pid)
      }
    )
    if (response.status === STATUS_NOT_FOUND) {
      return null
    }
    if (response.status !== STATUS_OK) {
      throw new ProcessQueryError('error', 'orca: process path lookup failed')
    }
    return decodePathBody(response.body)
  }

  const readProcessArgv = async (pid: number): Promise<readonly string[] | null> => {
    assertPathAllowed(pid)
    const response = await pathLane.request(
      (reqId) => encodeReadArgvRequest(reqId, pid),
      pathWatchdogMs,
      {
        beforeDispatch: () => assertPathAllowed(pid),
        onStall: () => quarantinePathPid(pid)
      }
    )
    if (response.status === STATUS_NOT_FOUND) {
      return null
    }
    if (response.status !== STATUS_OK) {
      throw new ProcessQueryError('error', 'orca: process argv lookup failed')
    }
    return decodeArgvBody(response.body)
  }

  const isTableStalled = (): boolean =>
    monotonicNow() < scanQuarantinedUntil || tableLane.abandonedCount() > 0
  const isPathStalled = (): boolean => pathLane.abandonedCount() > 0 || hasQuarantinedPathPid()

  return {
    isOutOfProcessHelper: true,
    hasEverStarted: () => tableLane.hasEverStarted() || pathLane.hasEverStarted(),
    isTableStalled,
    isPathStalled,
    isTableWarmingUp: () => tableLane.isWarmingUp() && !isTableStalled(),
    isPathWarmingUp: () => pathLane.isWarmingUp() && !isPathStalled(),
    readProcessTable,
    readProcessCwd: (pid) => readPath(OP_READ_CWD, pid),
    readProcessPath: (pid) => readPath(OP_READ_PATH, pid),
    readProcessArgv,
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
