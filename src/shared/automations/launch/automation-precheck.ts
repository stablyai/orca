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
    timeoutSeconds: normalizeAutomationPrecheckTimeoutSeconds(precheck?.timeoutSeconds),
    ...(precheck?.onError === 'run' ? { onError: 'run' as const } : {})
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

/** Whether a non-passing precheck broke (POSIX/SSH 126..255 vs Windows cmd.exe 9009; other Windows exit codes skip normally). */
export function isAutomationPrecheckError(
  result: Pick<AutomationPrecheckResult, 'timedOut' | 'error' | 'exitCode'>,
  options: { posixExitCodes: boolean }
): boolean {
  if (result.timedOut || result.error || result.exitCode === null) {
    return true
  }
  return options.posixExitCodes
    ? result.exitCode >= 126 && result.exitCode <= 255
    : result.exitCode === 9009
}

export function formatAutomationPrecheckFailure(
  result: Pick<AutomationPrecheckResult, 'timedOut' | 'durationMs' | 'error' | 'exitCode'>
): string {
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
  exitCode: number | null
  stderrLine: string
}

/** A skipped precheck's exit code and stderr line, or why a broken precheck ran anyway on full host records. */
export function getAutomationPrecheckSkipDetail(run: {
  status: string
  precheckResult?: {
    exitCode?: number | null
    timedOut?: boolean
    error?: string | null
    durationMs?: number
    stderr: string
  } | null
}): AutomationPrecheckSkipDetail | null {
  const result = run.precheckResult
  if (!result) {
    return null
  }
  const stderrLine = result.stderr
    .split(/\r\n|\r|\n/)
    .findLast((line) => line.trim() !== '')
    ?.trim()
  if (run.status === 'skipped_precheck') {
    return stderrLine ? { exitCode: result.exitCode ?? null, stderrLine } : null
  }
  // Never replace another skip's reason (e.g. skipped_unavailable), and ignore mobile's stripped schema.
  if (
    run.status.startsWith('skipped') ||
    typeof result.timedOut !== 'boolean' ||
    (!result.timedOut && !result.error && result.exitCode === 0)
  ) {
    return null
  }
  if (stderrLine && !result.timedOut && !result.error) {
    return { exitCode: result.exitCode ?? null, stderrLine }
  }
  const summary = formatAutomationPrecheckFailure({
    timedOut: result.timedOut,
    durationMs: result.durationMs ?? 0,
    error: result.error ?? null,
    exitCode: result.exitCode ?? null
  })
  return { exitCode: null, stderrLine: stderrLine ? `${summary} · ${stderrLine}` : summary }
}
