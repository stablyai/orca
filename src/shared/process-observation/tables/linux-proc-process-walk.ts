import { readdir, readFile, stat } from 'node:fs/promises'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'

/** Bounds the /proc reads in flight, so one walk can't monopolize the fs thread pool. */
export const PROC_READ_BATCH = 128
/** Exited mid-scan, or another user's process hidden from this one. */
const SKIPPED_READ_ERRORS = new Set(['ENOENT', 'ESRCH', 'EACCES', 'EPERM'])

export type LinuxProcProcess = {
  parent: number | null
  name: string
  state: string
  /** The foreground process group of its terminal; -1 without one. */
  terminalGroup: number
}

/** The name may hold spaces or parens, so split on the last. */
function parseStat(text: string): LinuxProcProcess {
  const close = text.lastIndexOf(')')
  const fields = text.slice(close + 2).split(' ')
  const parent = Number(fields[1])
  return {
    name: text.slice(text.indexOf('(') + 1, close),
    parent: Number.isSafeInteger(parent) ? parent : null,
    state: fields[0] ?? '',
    terminalGroup: Number(fields[5])
  }
}

/** Every process but this one from /proc, for hosts whose `ps` can't give a table; only `uid`'s
 *  when given. null when /proc can't be read, since a partial table would hide running work. */
export async function walkLinuxProcesses(
  uid?: number
): Promise<Map<number, LinuxProcProcess> | null> {
  const processes = new Map<number, LinuxProcProcess>()
  const readOne = async (name: string): Promise<void> => {
    const pid = Number(name)
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) {
      return
    }
    try {
      if (uid !== undefined && (await stat(`/proc/${pid}`)).uid !== uid) {
        return
      }
      processes.set(pid, parseStat(await readFile(`/proc/${pid}/stat`, 'utf-8')))
    } catch (error) {
      if (!SKIPPED_READ_ERRORS.has(errnoCodeOrUnknown(error))) {
        throw error
      }
    }
  }
  try {
    const names = await readdir('/proc')
    for (let at = 0; at < names.length; at += PROC_READ_BATCH) {
      await Promise.all(names.slice(at, at + PROC_READ_BATCH).map(readOne))
    }
  } catch {
    return null
  }
  return processes
}
