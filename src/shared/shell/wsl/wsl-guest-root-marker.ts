import type { AgentProcessIdentity } from '../../agent-status/process/agent-process-presence'

/** The guest PID and Linux start identity of a WSL pane's root shell, printed once by its
 *  provider-owned bootstrap before any user startup file runs. */
export type WslGuestRoot = { pid: number; startTime: string }

// oxlint-disable-next-line no-control-regex -- the marker is an OSC sequence: ESC ... BEL.
const MARKER_RE = /\x1b\]777;topo-wsl-root:(\d{1,10}):([0-9a-f-]{36}):(\d{1,20})\x07/
const MARKER_MAX_LENGTH = 96
// The bootstrap prints before exec'ing the login shell; later output is the user's, never trusted.
const LAUNCH_WINDOW_BYTES = 64 * 1024

/** `sh -c` keeps its PID across `exec`, so the marker names the login shell that follows. The
<<<<<<< HEAD
 *  start identity matches the hook capture's Linux form (`<boot_id>:<starttime>`). */
export const WSL_GUEST_ROOT_MARKER_COMMAND =
  '{ _topo_root=$(awk \'NR==1{b=$0;next}{print b":"$22}\' /proc/sys/kernel/random/boot_id /proc/$$/stat 2>/dev/null) && printf \'\\033]777;topo-wsl-root:%s:%s\\007\' "$$" "$_topo_root"; true; }'
=======
 *  start identity matches the hook capture's Linux form (`<boot_id>:<starttime>`): starttime is
 *  field 22, counted after the last ") " since comm may hold spaces and parens. Builtins only:
 *  minimal distros ship no awk (#65477), and a function keeps the shell's own arguments.
 *  `procRoot` is a test seam. */
export function wslGuestRootMarkerCommand(procRoot = '/proc'): string {
  return (
    '{ _orca_root_start() { _orca_start=${20-}; }; _orca_start=; ' +
    `IFS= read -r _orca_boot < ${procRoot}/sys/kernel/random/boot_id && ` +
    `IFS= read -r _orca_stat < ${procRoot}/$$/stat && _orca_root_start \${_orca_stat##*") "} && ` +
    '[ -n "$_orca_start" ] && ' +
    'printf \'\\033]777;orca-wsl-root:%s:%s:%s\\007\' "$$" "$_orca_boot" "$_orca_start"; true; } 2>/dev/null'
  )
}

export const WSL_GUEST_ROOT_MARKER_COMMAND = wslGuestRootMarkerCommand()
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32

/** Watch a WSL pane's first output for its root marker; never rewrites the stream. */
export function createWslGuestRootObserver(
  onRoot: (root: WslGuestRoot) => void
): (data: string) => void {
  let seen = 0
  let tail = ''
  return (data) => {
    if (seen >= LAUNCH_WINDOW_BYTES) {
      return
    }
    seen += data.length
    const window = tail + data
    const match = MARKER_RE.exec(window)
    if (match) {
      seen = LAUNCH_WINDOW_BYTES
      const pid = Number(match[1])
      if (pid > 1) {
        onRoot({ pid, startTime: `${match[2]}:${match[3]}` })
      }
      return
    }
    tail = window.slice(-MARKER_MAX_LENGTH)
  }
}

export function readWslGuestRoot(value: unknown): WslGuestRoot | undefined {
  if (typeof value !== 'object' || value === null || !('pid' in value) || !('startTime' in value)) {
    return undefined
  }
  const { pid, startTime } = value
  return typeof pid === 'number' &&
    Number.isSafeInteger(pid) &&
    pid > 1 &&
    typeof startTime === 'string' &&
    /^[0-9a-f-]{36}:\d{1,20}$/.test(startTime)
    ? { pid, startTime }
    : undefined
}

export function wslGuestRootIdentity(root: WslGuestRoot): AgentProcessIdentity {
  return { pid: root.pid, platform: 'linux', startTime: root.startTime }
}
