/** Standalone compiled `orcad` executable names used by zero-Node distribution slots. */
export const ORCAD_STANDALONE_POSIX_EXECUTABLE = 'orcad'
export const ORCAD_STANDALONE_WINDOWS_EXECUTABLE = 'orcad.exe'

export function orcadStandaloneExecutable(target: string): string {
  return target === 'win32' || target.startsWith('win32-')
    ? ORCAD_STANDALONE_WINDOWS_EXECUTABLE
    : ORCAD_STANDALONE_POSIX_EXECUTABLE
}
