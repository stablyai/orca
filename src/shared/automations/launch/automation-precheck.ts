import type { AutomationPrecheck } from '../automation-definition'
import type { AutomationPrecheckResult } from '../history/automation-run'

export const DEFAULT_AUTOMATION_PRECHECK_TIMEOUT_SECONDS = 60
export const MAX_AUTOMATION_PRECHECK_TIMEOUT_SECONDS = 600
export const MAX_AUTOMATION_PRECHECK_OUTPUT_CHARS = 4000
const MAX_AUTOMATION_PRECHECK_ID_BYTES = 256
const MAX_AUTOMATION_PRECHECK_SCHEDULED_FOR_MS = 8_640_000_000_000_000
const precheckIdEncoder = new TextEncoder()

export type AutomationPrecheckInvocation = {
  automationId: string
  runId: string
  scheduledFor: number
}

export const PRECHECK_IDENTITY_INVALID_ERROR = 'Precheck run identity is invalid.'
export const PRECHECK_OWNERSHIP_INVALID_ERROR =
  'Precheck run is no longer owned by an active dispatch.'
export const PRECHECK_START_FAILED_ERROR = 'Precheck could not start.'

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      return true
    }
  }
  return false
}

function isValidAutomationPrecheckId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    !hasControlChar(value) &&
    precheckIdEncoder.encode(value).byteLength <= MAX_AUTOMATION_PRECHECK_ID_BYTES
  )
}

export function isValidAutomationPrecheckInvocation(
  value: unknown
): value is AutomationPrecheckInvocation {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  if (!('automationId' in value) || !('runId' in value) || !('scheduledFor' in value)) {
    return false
  }
  const { automationId, runId, scheduledFor } = value
  return (
    isValidAutomationPrecheckId(automationId) &&
    isValidAutomationPrecheckId(runId) &&
    typeof scheduledFor === 'number' &&
    Number.isSafeInteger(scheduledFor) &&
    scheduledFor >= 0 &&
    scheduledFor <= MAX_AUTOMATION_PRECHECK_SCHEDULED_FOR_MS
  )
}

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
