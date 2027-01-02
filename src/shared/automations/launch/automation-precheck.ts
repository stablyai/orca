import type { AutomationPrecheck } from '../automation-definition'
import type { AutomationPrecheckResult } from '../history/automation-run'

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

export function formatAutomationPrecheckFailure(result: AutomationPrecheckResult): string {
  if (result.timedOut) {
    return `Precheck timed out after ${formatAutomationPrecheckTimeout(
      Math.max(1, Math.round(result.durationMs / 1000))
    )}.`
  }
  if (result.error) {
    return `Precheck failed: ${result.error}`
  }
  return `Precheck exited with code ${result.exitCode ?? 'unknown'}.`
}

export type AutomationPrecheckSkipDetail = {
  /** Null when the check exited on its own. A refused check also records `error`, so the words must fit both. */
  problem: 'timedOut' | 'didNotFinish' | null
  exitCode: number | null
  stderrLine: string
}

/** What a skipped precheck's row adds; null for an exit with no stderr so ordinary skips stay plain. */
export function getAutomationPrecheckSkipDetail(run: {
  status: string
  precheckResult?: {
    exitCode?: number | null
    timedOut?: boolean | null
    error?: string | null
    stderr: string
  } | null
}): AutomationPrecheckSkipDetail | null {
  if (run.status !== 'skipped_precheck' || !run.precheckResult) {
    return null
  }
  const { exitCode = null, timedOut, error, stderr } = run.precheckResult
  const problem = timedOut ? 'timedOut' : error ? 'didNotFinish' : null
  const lines = stderr.split(/\r\n|\r|\n/)
  const stderrLine = lines.findLast((line) => line.trim() !== '')?.trim() ?? ''
  return problem || stderrLine ? { problem, exitCode, stderrLine } : null
}
