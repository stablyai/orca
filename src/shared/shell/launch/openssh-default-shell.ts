import { runProcessSync } from '@orca/process-host'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'

const OPENSSH_REGISTRY_KEY = 'HKLM\\SOFTWARE\\OpenSSH'
const FAILED_PROBE_COOLDOWN_MS = 30_000
let openSshDefaultShell: string | undefined
let retryProbeAt = -Infinity

/** The Windows OpenSSH server's `DefaultShell` login shell, or '' when unset or unreadable. Memoized; failed probes retry after a cooldown. */
export function readOpenSshDefaultShell(): string {
  if (openSshDefaultShell !== undefined) {
    return openSshDefaultShell
  }
  if (performance.now() < retryProbeAt) {
    return ''
  }

  try {
    const result = runProcessSync({
      program: windowsSystem32Binary('reg.exe'),
      args: ['query', OPENSSH_REGISTRY_KEY, '/v', 'DefaultShell'],
      timeoutMs: 3000
    })
    // reg.exe exits 1 when the value is unset, which is a real answer.
    if (result.code === 0 || result.code === 1) {
      openSshDefaultShell =
        result.stdout.match(/^\s*DefaultShell\s+REG_\w+\s+(.+?)\s*$/im)?.[1] ?? ''
      return openSshDefaultShell
    }
  } catch {
    // Unreadable: retry after the cooldown.
  }

  // The probe blocks for up to 3s, so a failing one must not run on every launch.
  retryProbeAt = performance.now() + FAILED_PROBE_COOLDOWN_MS
  return ''
}
