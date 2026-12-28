import { readFile, realpath } from 'node:fs/promises'
import { win32 } from 'node:path'
import { parseWindowsCmdShim } from '@orca/process-host/windows-cmd-shim-resolution'

// A package manager's .cmd shim names the file it runs; a hand-written wrapper is the installed file itself.
export async function packagedCommandFile(
  program: string,
  knownRealPath?: string | null
): Promise<string | null> {
  const realPath =
    knownRealPath !== undefined ? knownRealPath : await realpath(program).catch(() => null)
  if (!realPath || !/\.cmd$/i.test(realPath)) {
    return realPath
  }
  const shim = parseWindowsCmdShim(await readFile(realPath, 'utf8').catch(() => ''))
  if (!shim) {
    return realPath
  }
  return win32.resolve(win32.dirname(realPath), shim.kind === 'node' ? shim.script : shim.target)
}
