import type { AutomationPrecheck } from '../automation-definition'
import type { AutomationPrecheckResult, AutomationRunStatus } from '../history/automation-run'
import { ellipsizeCodeUnits } from '../../text/surrogate-safe-text-slice'

export const DEFAULT_AUTOMATION_PRECHECK_TIMEOUT_SECONDS = 60
export const MAX_AUTOMATION_PRECHECK_TIMEOUT_SECONDS = 600
export const MAX_AUTOMATION_PRECHECK_OUTPUT_CHARS = 4000

export function normalizeAutomationPrecheckTimeoutSeconds(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_AUTOMATION_PRECHECK_TIMEOUT_SECONDS
  }
  return Math.min(MAX_AUTOMATION_PRECHECK_TIMEOUT_SECONDS, Math.max(1, Math.floor(value)))
}

export function normalizeAutomationPrecheck(
  precheck: AutomationPrecheck | null | undefined
): AutomationPrecheck | null {
  const command = typeof precheck?.command === 'string' ? precheck.command.trim() : ''
  if (!command) {
    return null
  }
  return {
    command,
    timeoutSeconds: normalizeAutomationPrecheckTimeoutSeconds(precheck?.timeoutSeconds)
  }
}

export function formatAutomationPrecheckTimeout(seconds: number): string {
  return `${seconds}s`
}

export function didAutomationPrecheckPass(
  result: AutomationPrecheckResult | null | undefined
): boolean {
  return Boolean(result && !result.timedOut && !result.error && result.exitCode === 0)
}

// The shell could not run the command: not executable or not found (126, 127), cmd.exe's not recognized (9009).
const COMMAND_DID_NOT_RUN_EXIT_CODES: ReadonlySet<number> = new Set([126, 127, 9009])
// Python's traceback header, and the version line Node.js prints after an uncaught exception.
const UNCAUGHT_EXCEPTION_LINES = [
  /Traceback \(most recent call last\):\r?$/m,
  /^Node\.js v\d+\.\d+\.\d+\r?$/m
]
// Node.js puts its version and the stack frames after the error line.
const NOT_A_CRASH_CAUSE_LINE = /^(?:Node\.js v\d+\.\d+\.\d+|at .+)$/
const MAX_PRECHECK_CRASH_CAUSE_CHARS = 200

/** Ended without choosing to skip: an uncaught exception, a command that could not run, or no exit code. */
function didAutomationPrecheckCrash(result: AutomationPrecheckResult): boolean {
  if (result.timedOut || result.error || result.exitCode === 0) {
    return false
  }
  return (
    result.exitCode === null ||
    COMMAND_DID_NOT_RUN_EXIT_CODES.has(result.exitCode) ||
    result.uncaughtException === true ||
    UNCAUGHT_EXCEPTION_LINES.some((line) => line.test(result.stderr))
  )
}

const MAX_SCANNED_PARTIAL_LINE_CHARS = 512

/** Watches all of a precheck's stderr for an uncaught-exception line, since only its tail is kept
 *  and a long traceback can push its header out of that tail. */
export function createPrecheckUncaughtExceptionScanner(): {
  write: (text: string) => void
  seen: () => boolean
} {
  let partial = ''
  let seen = false
  const test = (line: string): boolean => UNCAUGHT_EXCEPTION_LINES.some((re) => re.test(line))
  return {
    write: (text) => {
      if (seen) {
        return
      }
      const lines = `${partial}${text}`.split('\n')
      partial = (lines.pop() ?? '').slice(-MAX_SCANNED_PARTIAL_LINE_CHARS)
      seen = lines.some(test)
    },
    seen: () => seen || test(partial)
  }
}

/** The final status of a scheduled run whose precheck did not pass. */
export function automationPrecheckStopStatus(
  result: AutomationPrecheckResult
): Extract<AutomationRunStatus, 'skipped_precheck' | 'precheck_failed'> {
  return didAutomationPrecheckCrash(result) ? 'precheck_failed' : 'skipped_precheck'
}

function precheckCrashCause(stderr: string): string | null {
  const lines = stderr.split(/\r?\n/)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim()
    if (line && !NOT_A_CRASH_CAUSE_LINE.test(line)) {
      return ellipsizeCodeUnits(line, MAX_PRECHECK_CRASH_CAUSE_CHARS)
    }
  }
  return null
}

export function formatAutomationPrecheckFailure(result: AutomationPrecheckResult): string {
  if (result.timedOut) {
    return `Precheck timed out after ${formatAutomationPrecheckTimeout(
      Math.max(1, Math.round(result.durationMs / 1000))
    )}.`
  }
  if (result.error) {
    return `Precheck failed: ${result.error}`
  }
  if (didAutomationPrecheckCrash(result)) {
    const exit = result.exitCode === null ? 'without an exit code' : `with code ${result.exitCode}`
    const cause = precheckCrashCause(result.stderr)
    return cause ? `Precheck crashed ${exit}: ${cause}` : `Precheck crashed ${exit}.`
  }
  return `Precheck exited with code ${result.exitCode ?? 'unknown'}.`
}
