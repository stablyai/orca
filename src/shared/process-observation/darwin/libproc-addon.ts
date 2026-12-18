import {
  DEADLINE_PASSED,
  beforeDeadline,
  monotonicNow
} from '../../concurrency/deadline-settle-notifier'
import { isBunStandaloneRuntime } from '../../runtime/bun-compiled-executable'
import { createLibprocHelperAddon } from './libproc-helper-client'
import {
  hasAsyncPathReads,
  loadNativeLibprocAddon,
  type LibprocAddon
} from './libproc-native-loader'

export type { LibprocAddon, LibprocProcessRow, LibprocQuery } from './libproc-native-loader'

let cachedAddon: LibprocAddon | null | undefined

/** The libproc reader proxied through an isolated helper process, or null where ps/lsof must still run.
 * Vitest keeps the subprocess path so ps fixtures stay authoritative. */
export function loadLibprocAddon(): LibprocAddon | null {
  if (process.platform !== 'darwin' || process.env.VITEST === 'true' || isBunStandaloneRuntime()) {
    return null
  }
  if (cachedAddon !== undefined) {
    return cachedAddon
  }
  const native = loadNativeLibprocAddon()
  if (native === null) {
    cachedAddon = null
    return cachedAddon
  }
  if (!hasAsyncPathReads(native)) {
    console.warn('[process-table] node-pty lacks the async cwd/path reader; using lsof for those')
  }
  cachedAddon = createLibprocHelperAddon()
  return cachedAddon
}

// A lookup stuck on a dead mount pins a helper worker; with table reads' cap (libproc-native-reads.ts)
// this keeps another helper thread free.
const MAX_OUTSTANDING_PATH_READS = 1
// Path lookups take microseconds; past this the mount is wedged and lsof -b answers instead. lsof can block in the same
// PROC_PIDVNODEPATHINFO, but in a child process (one per pid), not on the host's thread pool.
const PATH_READ_TIMEOUT_MS = 250
let outstandingPathReads = 0

/** cwd or executable path read in process, or undefined when only lsof can answer (no addon, a slow or wedged lookup). */
export async function readLibprocProcessFilePath(
  which: 'cwd' | 'executable',
  pid: number
): Promise<string | null | undefined> {
  const addon = loadLibprocAddon()
  const read = which === 'cwd' ? addon?.readProcessCwd : addon?.readProcessPath
  if (!read || outstandingPathReads >= MAX_OUTSTANDING_PATH_READS) {
    return undefined
  }
  let pending: Promise<string | null>
  try {
    pending = read(pid)
  } catch {
    return undefined
  }
  outstandingPathReads += 1
  const release = (): void => {
    outstandingPathReads -= 1
  }
  pending.then(release, release)
  try {
    const path = await beforeDeadline(pending, monotonicNow() + PATH_READ_TIMEOUT_MS)
    return path === DEADLINE_PASSED ? undefined : path
  } catch {
    return undefined
  }
}
