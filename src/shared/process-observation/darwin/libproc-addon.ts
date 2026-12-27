import { isBunStandaloneRuntime } from '../../runtime/bun-compiled-executable'
import { installSiblingRequire } from '../../runtime/install-sibling-require'
import {
  DEADLINE_PASSED,
  beforeDeadline,
  monotonicNow
} from '../../concurrency/deadline-settle-notifier'
import { createProcessQueryClient } from './process-query-client'
import {
  isProcessQueryStalledError,
  isProcessQueryUnavailableError
} from './process-query-protocol'
import { errorMessage } from '../../errors/error-message'

/** One `kinfo_proc` from macOS `orca-process-query` (or legacy `pty.node` fallback during bake). */
export type LibprocProcessRow = {
  pid: number
  ppid: number
  pgid: number
  tpgid: number
  /** `e_tdev`; -1 (NODEV) without a controlling terminal. */
  tdev: number
  /** `p_stat`: SIDL 1, SRUN 2, SSLEEP 3, SSTOP 4, SZOMB 5. */
  status: number
  flags: number
  /** `p_nice`; absent from older builds. */
  nice?: number
  /** Effective uid (`cr_uid`), which decides whether KERN_PROCARGS2 may read argv. */
  uid?: number
  sessionLeader: boolean
  startSec: number
  /** `p_starttime.tv_usec`, telling apart processes a reused pid started within one second. */
  startUsec?: number
  comm: string
  /** ps's command text (getproclline + strvis in the query's LC_CTYPE). */
  command?: string
  /** Set by argv recovery, not the addon: monotonic ms no later than setuid ps read `command`, so ages never understate. */
  commandReadAtMs?: number
  /** argv was unreadable (another user's, exiting or mid-exec): `command` holds `(comm)`, where setuid ps may print argv. */
  commandIncomplete?: boolean
}

/** `pids` and `tty` are exclusive; `tty` follows ps -t naming. Null when the terminal does not exist. */
export type LibprocQuery = {
  command: boolean
  pids?: readonly number[]
  tty?: string
  ctype?: string
}

export type LibprocAddon = {
  /** True when backed by the out-of-process `orca-process-query` helper (never fall back to ps/lsof on stall). */
  isOutOfProcessHelper?: boolean
  /** True once at least one helper worker has completed its startup handshake. */
  hasEverStarted?: () => boolean
  /** True when the table lane has an active scan quarantine or unreaped abandoned worker. */
  isTableStalled?: () => boolean
  /** True when the path lane has an active pid quarantine or unreaped abandoned worker. */
  isPathStalled?: () => boolean
  /** True while the table lane is performing its initial startup handshake. */
  isTableWarmingUp?: () => boolean
  /** True while the path lane is performing its initial startup handshake. */
  isPathWarmingUp?: () => boolean
  /** Reads process rows via `orca-process-query` (or legacy libuv worker); argv for a whole table costs ~20ms. */
  readProcessTable: (query: LibprocQuery) => Promise<LibprocProcessRow[] | null>
  /** PROC_PIDVNODEPATHINFO and proc_pidpath can block on a dead network mount. */
  readProcessCwd?: (pid: number) => Promise<string | null>
  readProcessPath?: (pid: number) => Promise<string | null>
  /** Exact argv for one pid, helper only; never flattened display text. */
  readProcessArgv?: (pid: number) => Promise<readonly string[] | null>
}

export type LibprocReaderMode = 'helper' | 'addon' | 'off'

const requireFromHere = installSiblingRequire(__filename)
let cachedAddon: LibprocAddon | null | undefined
let cachedLegacyAddon: LibprocAddon | null | undefined

function parseReaderMode(): LibprocReaderMode {
  const raw = process.env.ORCA_LIBPROC_READER?.trim().toLowerCase()
  if (raw === 'off') {
    return 'off'
  }
  if (raw === 'addon') {
    return 'addon'
  }
  return 'helper'
}

function hasAsyncPathReads(addon: LibprocAddon): boolean {
  return typeof addon.readProcessCwd === 'function' && typeof addon.readProcessPath === 'function'
}

function isLibprocAddon(native: unknown): native is LibprocAddon {
  return (
    typeof native === 'object' &&
    native !== null &&
    'readProcessTable' in native &&
    typeof native.readProcessTable === 'function'
  )
}

function loadLegacyPtyAddon(): LibprocAddon | null {
  if (isBunStandaloneRuntime()) {
    return null
  }
  if (cachedLegacyAddon !== undefined) {
    return cachedLegacyAddon
  }
  try {
    const utils: unknown = requireFromHere('node-pty/lib/utils')
    const native: unknown =
      typeof utils === 'object' &&
      utils !== null &&
      'loadNativeModule' in utils &&
      typeof utils.loadNativeModule === 'function'
        ? utils.loadNativeModule('pty')?.module
        : null
    // An older pty.node exports positional processTable() instead; it must not match. Its synchronous processCwd and
    // processPath are never called: they can block the event loop on a dead mount.
    cachedLegacyAddon = isLibprocAddon(native) ? native : null
    if (cachedLegacyAddon && !hasAsyncPathReads(cachedLegacyAddon)) {
      console.warn('[process-table] node-pty lacks the async cwd/path reader; using lsof for those')
    }
  } catch {
    cachedLegacyAddon = null
  }
  return cachedLegacyAddon
}

/**
 * Helper-backed reader with unavailable-only fallback to legacy `pty.node` during bake.
 * Never falls back to `pty.node` on timeout/stall (which would wedge the host process in U state).
 */
function createHelperBackedAddon(): LibprocAddon {
  const client = createProcessQueryClient()
  let helperUnavailable = false

  const fallbackOnUnavailable = (error: unknown): LibprocAddon | null => {
    if (!isProcessQueryUnavailableError(error)) {
      return null
    }
    if (
      client.hasEverStarted?.() ||
      client.isTableStalled?.() ||
      client.isPathStalled?.() ||
      client.isTableWarmingUp?.() ||
      client.isPathWarmingUp?.()
    ) {
      return null
    }
    if (!helperUnavailable) {
      helperUnavailable = true
      console.warn(
        '[process-table] orca-process-query unavailable; falling back to legacy reader / ps',
        errorMessage(error)
      )
    }
    return loadLegacyPtyAddon()
  }

  return {
    get isOutOfProcessHelper() {
      return !helperUnavailable
    },
    isTableStalled: () => !helperUnavailable && (client.isTableStalled?.() ?? false),
    isPathStalled: () => !helperUnavailable && (client.isPathStalled?.() ?? false),
    isTableWarmingUp: () => !helperUnavailable && (client.isTableWarmingUp?.() ?? false),
    isPathWarmingUp: () => !helperUnavailable && (client.isPathWarmingUp?.() ?? false),
    readProcessTable: async (query) => {
      if (helperUnavailable) {
        const legacy = loadLegacyPtyAddon()
        if (legacy) {
          return legacy.readProcessTable(query)
        }
        throw new Error('orca-process-query unavailable')
      }
      try {
        return await client.readProcessTable(query)
      } catch (error) {
        const legacy = fallbackOnUnavailable(error)
        if (legacy) {
          return legacy.readProcessTable(query)
        }
        throw error
      }
    },
    readProcessCwd: async (pid) => {
      if (helperUnavailable) {
        const legacy = loadLegacyPtyAddon()
        if (legacy?.readProcessCwd) {
          return legacy.readProcessCwd(pid)
        }
        throw new Error('orca-process-query unavailable')
      }
      try {
        return await client.readProcessCwd(pid)
      } catch (error) {
        const legacy = fallbackOnUnavailable(error)
        if (legacy?.readProcessCwd) {
          return legacy.readProcessCwd(pid)
        }
        throw error
      }
    },
    readProcessPath: async (pid) => {
      if (helperUnavailable) {
        const legacy = loadLegacyPtyAddon()
        if (legacy?.readProcessPath) {
          return legacy.readProcessPath(pid)
        }
        throw new Error('orca-process-query unavailable')
      }
      try {
        return await client.readProcessPath(pid)
      } catch (error) {
        const legacy = fallbackOnUnavailable(error)
        if (legacy?.readProcessPath) {
          return legacy.readProcessPath(pid)
        }
        throw error
      }
    },
    readProcessArgv: async (pid) => {
      if (helperUnavailable) {
        return null
      }
      try {
        return await client.readProcessArgv(pid)
      } catch {
        return null
      }
    }
  }
}

/** The macOS process reader, or null where ps/lsof must still run (non-macOS, Vitest, or ORCA_LIBPROC_READER=off). */
export function loadLibprocAddon(): LibprocAddon | null {
  if (process.platform !== 'darwin' || process.env.VITEST === 'true') {
    return null
  }
  const mode = parseReaderMode()
  if (mode === 'off') {
    return null
  }
  if (cachedAddon !== undefined) {
    return cachedAddon
  }
  if (mode === 'addon') {
    cachedAddon = loadLegacyPtyAddon()
    if (cachedAddon === null) {
      console.warn('[process-table] node-pty lacks the libproc reader; falling back to ps and lsof')
    }
    return cachedAddon
  }
  cachedAddon = createHelperBackedAddon()
  return cachedAddon
}

const MAX_OUTSTANDING_PATH_READS = 2
const PATH_READ_TIMEOUT_MS = 250
let outstandingPathReads = 0

/** Exact argv for one pid via the out-of-process helper; null on stall, unavailable/legacy reader or bad response. */
export async function readLibprocProcessArgv(pid: number): Promise<readonly string[] | null> {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff) {
    return null
  }
  const addon = loadLibprocAddon()
  if (!addon || addon.isOutOfProcessHelper !== true || !addon.readProcessArgv) {
    return null
  }
  try {
    return await addon.readProcessArgv(pid)
  } catch {
    return null
  }
}

/**
 * cwd or executable path via the macOS reader:
 * - `string`: resolved path
 * - `null`: process has no path OR helper stalled on a hung mount (do NOT fall back to lsof)
 * - `undefined`: reader unavailable/busy/slow (callers may fall back to lsof)
 */
export async function readLibprocProcessFilePath(
  which: 'cwd' | 'executable',
  pid: number
): Promise<string | null | undefined> {
  const addon = loadLibprocAddon()
  const read = which === 'cwd' ? addon?.readProcessCwd : addon?.readProcessPath
  if (!read) {
    return undefined
  }
  if (outstandingPathReads >= MAX_OUTSTANDING_PATH_READS) {
    return addon?.isOutOfProcessHelper && !addon.isPathWarmingUp?.() ? null : undefined
  }
  let pending: Promise<string | null>
  try {
    pending = read(pid)
  } catch (error) {
    return isProcessQueryStalledError(error) || addon?.isPathStalled?.() ? null : undefined
  }
  outstandingPathReads += 1
  const release = (): void => {
    outstandingPathReads -= 1
  }
  pending.then(release, release)
  try {
    const path = await beforeDeadline(pending, monotonicNow() + PATH_READ_TIMEOUT_MS)
    if (path === DEADLINE_PASSED) {
      return addon?.isOutOfProcessHelper && !addon.isPathWarmingUp?.() ? null : undefined
    }
    return path
  } catch (error) {
    return isProcessQueryStalledError(error) || addon?.isPathStalled?.() ? null : undefined
  }
}
