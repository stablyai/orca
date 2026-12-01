import { sanitizeCrashReportString } from '../../crash-reporting/crash-report-redaction'
import type { AutomationRunFailureCodeFields } from './automation-run-failure-copy'

// Real ids across agents: "gpt-5.1-codex", "anthropic/claude-sonnet-4:thinking", "opus[1m]",
// "model@2025-01-01", "qwen3+vl". At least one letter or digit, so no punctuation-only token.
const MAX_MODEL_ID_LENGTH = 128
const MODEL_ID = /^(?=[^A-Za-z0-9]*[A-Za-z0-9])[A-Za-z0-9._:/@+[\]-]+$/

/** `value` as a model id fit to show, exactly as given, or null: rejected, never repaired. Spaces
 *  (at the ends too), control, format and BiDi characters, ANSI, redaction placeholders and
 *  secret-shaped text all fail. */
export function automationRunModelId(value: unknown): string | null {
  return typeof value === 'string' &&
    value.length <= MAX_MODEL_ID_LENGTH &&
    MODEL_ID.test(value) &&
    !/\[redacted/i.test(value) &&
    sanitizeCrashReportString(value) === value
    ? value
    : null
}

type RunFailureFields = {
  errorCode?: string | null
  errorParams?: AutomationRunFailureCodeFields['errorParams'] | null
}

/** The model an `agentModelUnavailable` run recorded; null when it recorded none fit to show. */
export function automationRunRecordedModel(params: RunFailureFields['errorParams']): string | null {
  return automationRunModelId(params?.model)
}

/** The run failed because its agent could not use its model, as main recorded with the code;
 *  `model` is null when none is fit to show. Null for any other run: a run without the code keeps
 *  its stored sentence. */
export function automationRunModelFailure(run: RunFailureFields): { model: string | null } | null {
  return run.errorCode === 'agentModelUnavailable'
    ? { model: automationRunRecordedModel(run.errorParams) }
    : null
}
