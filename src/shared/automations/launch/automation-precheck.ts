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

export function formatAutomationArtifactCheckFailure(result: AutomationPrecheckResult): string {
  if (result.timedOut) {
    return `Artifact check timed out after ${formatAutomationPrecheckTimeout(
      Math.max(1, Math.round(result.durationMs / 1000))
    )}.`
  }
  if (result.error) {
    return `Artifact check failed: ${result.error}`
  }
  return `Artifact check exited with code ${result.exitCode ?? 'unknown'}.`
}

export type AutomationPrecheckSkipDetail = {
  exitCode: number | null
  stderrLine: string
}

/** A skipped precheck's exit code and last stderr line; null when stderr is empty so ordinary skips stay plain. */
export function getAutomationPrecheckSkipDetail(run: {
  status: string
  precheckResult?: { exitCode?: number | null; stderr: string } | null
}): AutomationPrecheckSkipDetail | null {
  if (run.status !== 'skipped_precheck' || !run.precheckResult) {
    return null
  }
  const lines = run.precheckResult.stderr.split(/\r\n|\r|\n/)
  const stderrLine = lines.findLast((line) => line.trim() !== '')?.trim()
  if (!stderrLine) {
    return null
  }
  return { exitCode: run.precheckResult.exitCode ?? null, stderrLine }
}
