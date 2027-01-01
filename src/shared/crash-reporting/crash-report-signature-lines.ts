import type { CrashReportDetailValue, CrashReportRecord } from './crash-reporting'
import { describeWindowsExitCode } from './crash-report-exit-code'
import { decodePosixWaitStatus, describePosixWaitStatus } from './posix-wait-status'

type CrashSignatureSubject = Pick<CrashReportRecord, 'reason' | 'exitCode' | 'platform' | 'details'>

const HEX_UINT32_PATTERN = /^0x[0-9a-f]{1,8}$/i

function cleanSignatureToken(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const normalized = value.replace(/\s+/g, ' ').trim()
  return normalized.length > 0 ? normalized : null
}

function parseHexUint32(value: string): number | null {
  return HEX_UINT32_PATTERN.test(value) ? Number.parseInt(value, 16) : null
}

function formatSignatureExitTokens(report: CrashSignatureSubject): string[] {
  const tokens: string[] = []
  const minidumpCode = cleanSignatureToken(report.details.minidumpExceptionCode)
  const exitCode = report.exitCode

  if (report.platform === 'win32') {
    if (exitCode !== null && exitCode !== undefined) {
      if (report.reason === 'launch-failed' || exitCode === 0) {
        tokens.push(`exit=${exitCode}`)
      } else {
        tokens.push(describeWindowsExitCode(exitCode))
        const parsedMinidump = minidumpCode ? parseHexUint32(minidumpCode) : null
        if (parsedMinidump !== null && parsedMinidump !== exitCode >>> 0) {
          tokens.push(`exception=${describeWindowsExitCode(parsedMinidump)}`)
        }
      }
    } else if (minidumpCode) {
      const parsedMinidump = parseHexUint32(minidumpCode)
      tokens.push(parsedMinidump !== null ? describeWindowsExitCode(parsedMinidump) : minidumpCode)
    }
    return tokens
  }

  if (exitCode !== null && exitCode !== undefined) {
    if (report.reason === 'launch-failed' || exitCode === 0) {
      tokens.push(`exit=${exitCode}`)
    } else {
      const decoded = decodePosixWaitStatus(exitCode)
      tokens.push(decoded ? describePosixWaitStatus(decoded) : `exit=${exitCode}`)
    }
  } else if (minidumpCode) {
    tokens.push(minidumpCode)
  }
  return tokens
}

function formatSignatureLocation(details: Record<string, CrashReportDetailValue>): string | null {
  const checkFile = cleanSignatureToken(details.minidumpCheckFile)
  if (checkFile) {
    const checkLine = details.minidumpCheckLine
    return typeof checkLine === 'number' && Number.isFinite(checkLine)
      ? `${checkFile}:${checkLine}`
      : checkFile
  }
  const moduleName = cleanSignatureToken(details.minidumpFaultingModule)
  if (moduleName) {
    const offset = cleanSignatureToken(details.minidumpFaultingModuleOffset)
    return offset ? `${moduleName}+${offset}` : moduleName
  }
  return null
}

/** Compact deterministic crash signature for triage bucketing across exit codes and fault sites. */
function formatCrashReportSignature(report: CrashSignatureSubject): string {
  const parts: string[] = [cleanSignatureToken(report.reason) ?? 'unknown']
  parts.push(...formatSignatureExitTokens(report))
  const location = formatSignatureLocation(report.details)
  if (location) {
    parts.push(location)
  }
  const attribution = cleanSignatureToken(report.details.crashAttribution)
  if (attribution) {
    parts.push(attribution)
  }
  if (report.details.mainProcessDiedAbruptly === true) {
    parts.push('whole-app-abrupt-exit')
  }
  return parts.join(' | ')
}

/** Surface Crashpad fatal lines above details: Chromium CHECK’s bare STATUS_BREAKPOINT cannot identify the cause. */
function appendMinidumpSignatureLines(
  lines: string[],
  details: Record<string, CrashReportDetailValue>
): void {
  if (typeof details.minidumpCheckMessage === 'string') {
    lines.push(`Check failure: ${details.minidumpCheckMessage}`)
  }
  if (typeof details.minidumpFaultingModule === 'string') {
    const offset = details.minidumpFaultingModuleOffset
    const suffix = typeof offset === 'string' ? `+${offset}` : ''
    lines.push(`Faulting module: ${details.minidumpFaultingModule}${suffix}`)
  }
  const callerStack = cleanSignatureToken(details.minidumpCallerStack)
  if (callerStack) {
    lines.push(`Caller stack: ${callerStack}`)
  }
}

export function appendCrashReportSignatureLines(
  lines: string[],
  report: CrashSignatureSubject
): void {
  lines.push(`Signature: ${formatCrashReportSignature(report)}`)
  appendMinidumpSignatureLines(lines, report.details)
}
