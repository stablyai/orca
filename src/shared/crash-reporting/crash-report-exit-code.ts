import { decodePosixWaitStatus, describePosixWaitStatus } from './posix-wait-status'

export const WINDOWS_STATUS_COMMITMENT_LIMIT = 0xc000012d

const WINDOWS_EXCEPTION_NAMES: Record<number, string> = {
  0x80000003: 'STATUS_BREAKPOINT',
  0xc0000005: 'STATUS_ACCESS_VIOLATION',
  0xc0000017: 'STATUS_NO_MEMORY',
  0xc000001d: 'STATUS_ILLEGAL_INSTRUCTION',
  0xc0000022: 'STATUS_ACCESS_DENIED',
  0xc0000094: 'STATUS_INTEGER_DIVIDE_BY_ZERO',
  0xc0000096: 'STATUS_PRIVILEGED_INSTRUCTION',
  [WINDOWS_STATUS_COMMITMENT_LIMIT]: 'STATUS_COMMITMENT_LIMIT',
  0xc0000135: 'STATUS_DLL_NOT_FOUND',
  0xc0000139: 'STATUS_ENTRYPOINT_NOT_FOUND',
  0xc000013a: 'STATUS_CONTROL_C_EXIT',
  0xc0000142: 'STATUS_DLL_INIT_FAILED',
  0xc000026b: 'STATUS_DLL_INIT_FAILED_LOGOFF',
  0xc0000409: 'STATUS_STACK_BUFFER_OVERRUN',
  0xe0000008: 'STATUS_HEAP_OOM',
  0xffff7001: 'CRASHPAD_NO_DUMP_TIMEOUT',
  0xffff7002: 'CRASHPAD_SNAPSHOT_FAILED',
  0xffff7003: 'CRASHPAD_NOT_CONNECTED'
}

export function isWindowsCommitLimitExitCode(exitCode: number | null | undefined): boolean {
  return (
    typeof exitCode === 'number' &&
    Number.isInteger(exitCode) &&
    exitCode >>> 0 === WINDOWS_STATUS_COMMITMENT_LIMIT
  )
}

/** Preserve Electron's signed number while naming known Windows exception statuses. */
export function describeWindowsExitCode(exitCode: number): string {
  const unsigned = exitCode >>> 0
  const hex = `0x${unsigned.toString(16).padStart(8, '0')}`
  const name = WINDOWS_EXCEPTION_NAMES[unsigned]
  return name ? `${hex} ${name}` : hex
}

/** Show raw exit/wait status before decoded POSIX or Windows meaning; preserve launch-failed and clean zero codes unchanged. */
export function formatCrashReportExitCode(report: {
  exitCode: number | null
  platform: NodeJS.Platform
  reason: string
}): string {
  if (report.exitCode === null || report.exitCode === undefined) {
    return 'unknown'
  }
  if (report.platform === 'win32') {
    if (report.reason === 'launch-failed' || report.exitCode === 0) {
      return String(report.exitCode)
    }
    return `${report.exitCode} (${describeWindowsExitCode(report.exitCode)})`
  }
  const decoded = report.reason === 'launch-failed' ? null : decodePosixWaitStatus(report.exitCode)
  // A clean exit(0) decodes to itself; the suffix would only add noise.
  if (!decoded || (decoded.kind === 'exited' && report.exitCode === 0)) {
    return String(report.exitCode)
  }
  return `${report.exitCode} (${describePosixWaitStatus(decoded)})`
}
