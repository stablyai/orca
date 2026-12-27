import { lstat, readlink } from 'node:fs/promises'
import path from 'node:path'
import { errnoCodeOrUnknown } from '../../errors/errno-code'
import { readFileHead } from '../launch/cli-runtime-pairing-inputs'

// The python/python3 Store aliases open the Store instead of running Python.
const PYTHON_STORE_REDIRECTOR = 'appinstallerpythonredirector.exe'
const PE_HEADER_PROBE_BYTES = 1024
const PE_SIGNATURE = 0x00004550
const IMAGE_SUBSYSTEM_WINDOWS_CUI = 3

/** GUI Store apps can share an agent CLI name; only console PEs are safe to detect and probe. */
function isConsoleSubsystemPe(head: Uint8Array): boolean {
  if (head.length < 0x40 || head[0] !== 0x4d || head[1] !== 0x5a) {
    return false
  }
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength)
  const peOffset = view.getUint32(0x3c, true)
  // Signature (4) + COFF header (20); Subsystem is at +68 in both PE32 and PE32+ optional headers.
  const subsystemOffset = peOffset + 24 + 68
  return (
    subsystemOffset + 2 <= head.length &&
    view.getUint32(peOffset, true) === PE_SIGNATURE &&
    view.getUint16(subsystemOffset, true) === IMAGE_SUBSYSTEM_WINDOWS_CUI
  )
}

/** Store App Execution Aliases fail `stat()` with `EACCES`, but `lstat`/`readlink` reach the package binary. */
export async function isRunnableWindowsAppExecutionAlias(
  candidate: string,
  statError: unknown
): Promise<boolean> {
  if (errnoCodeOrUnknown(statError) !== 'EACCES') {
    return false
  }
  try {
    if (!(await lstat(candidate)).isSymbolicLink()) {
      return false
    }
    const target = path.resolve(path.dirname(candidate), await readlink(candidate))
    if (path.basename(target).toLowerCase() === PYTHON_STORE_REDIRECTOR) {
      return false
    }
    return isConsoleSubsystemPe(await readFileHead(target, PE_HEADER_PROBE_BYTES))
  } catch {
    return false
  }
}
