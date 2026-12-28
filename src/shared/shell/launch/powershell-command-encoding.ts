// Orca decodes output as UTF-8, but PowerShell 5.1 writes the OEM code page. Constrained Language Mode
// or a missing console makes the assignment throw; keep the OEM output rather than fail the command.
export const POWERSHELL_UTF8_OUTPUT_PREAMBLE =
  'try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch {}; '

export function encodePowerShellCommand(command: string): string {
  // Sandboxed renderers lack Buffer; use browser-safe globals for PowerShell’s required UTF-16LE encoding.
  let bytes = ''
  for (let index = 0; index < command.length; index += 1) {
    const code = command.charCodeAt(index)
    bytes += String.fromCharCode(code & 0xff, code >>> 8)
  }
  return btoa(bytes)
}

export function decodePowerShellCommand(encoded: string): string | undefined {
  try {
    const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0))
    return new TextDecoder('utf-16le', { fatal: true }).decode(bytes)
  } catch {
    return undefined
  }
}
