import { AGENT_SESSION_FAILURE_COPY as CHAT } from '../../agent-session/failures/agent-session-failure-copy'
import { UNNAMED_MODEL_DETAIL } from '../../agent-session/failures/agent-session-failure'
import { TUI_AGENT_DISPLAY_NAMES } from '../../agent-launch/catalog/tui-agent-display-names'
import { sanitizeCrashReportString } from '../../crash-reporting/crash-report-redaction'
import type { AutomationRunFailureCodeFields } from './automation-run-failure-copy'
import type { AutomationBotRunsIn } from '../../automation-bot-target'

// Real ids across agents: "gpt-5.1-codex", "anthropic/claude-sonnet-4:thinking", "opus[1m]",
// "model@2025-01-01", "qwen3+vl". Anything else is not shown as a model.
const MODEL_ID = /^[A-Za-z0-9._:/@+[\]-]{1,128}$/

/** `value` as a model id fit to show, or null: rejected, never repaired. Control and BiDi
 *  characters, ANSI, whitespace, redaction placeholders and secret-shaped text all fail. */
export function automationRunModelId(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const id = value.trim()
  return MODEL_ID.test(id) && !id.includes('[redacted') && sanitizeCrashReportString(id) === id
    ? id
    : null
}

type RunFailureFields = {
  error: string | null
  errorCode?: string | null
  errorParams?: AutomationRunFailureCodeFields['errorParams'] | null
}

/** The model an `agentModelUnavailable` run recorded; null when it recorded none fit to show. */
export function automationRunRecordedModel(params: RunFailureFields['errorParams']): string | null {
  return automationRunModelId(params?.model)
}

// Every name main ever put before "couldn't use": today's agents, removed ones, and the fallback.
const STORED_AGENT_NAMES = new Set<string>([
  ...Object.values(TUI_AGENT_DISPLAY_NAMES),
  'Gemini',
  CHAT.theAgent
])
// The stored line is at most 512 characters; anything longer is not that sentence.
const MAX_STORED_SENTENCE = 512

/** The Chat's model sentence ("<agent> couldn't use <model>. Pick another model and send again."),
 *  split from its own template so a wording change there reads nothing rather than misreads. */
const STORED_SENTENCE = (() => {
  const template = CHAT.modelUnavailable
  const agentEnd = template.indexOf('{{agent}}') + '{{agent}}'.length
  const detail = template.indexOf('{{detail}}')
  return template.startsWith('{{agent}}') && detail > agentEnd
    ? {
        between: template.slice(agentEnd, detail),
        suffix: template.slice(detail + '{{detail}}'.length)
      }
    : null
})()

/** A run stored before the code, by a known agent: its model, or null when none is fit to show. */
function storedSentenceModel(error: string): { model: string | null } | null {
  // Main stored one line with control and format characters already replaced: any here is not it.
  if (!STORED_SENTENCE || error.length > MAX_STORED_SENTENCE || /[\p{Cc}\p{Cf}]/u.test(error)) {
    return null
  }
  const { between, suffix } = STORED_SENTENCE
  if (!error.endsWith(suffix)) {
    return null
  }
  const body = error.slice(0, error.length - suffix.length)
  const at = body.indexOf(between)
  if (at === -1 || !STORED_AGENT_NAMES.has(body.slice(0, at))) {
    return null
  }
  const named = body.slice(at + between.length)
  const unnamed = named === UNNAMED_MODEL_DETAIL || named === CHAT.selectedModel
  return { model: unnamed ? null : automationRunModelId(named) }
}

/** The run failed because its agent could not use its model; `model` is null when none is fit to
 *  show. Null for any other failure and for a newer code this build does not know. A run stored
 *  before the code counts only when it may have run in a new conversation: in an existing chat
 *  the model is not changed in Edit. */
export function automationRunModelFailure(
  run: RunFailureFields,
  runsIn?: AutomationBotRunsIn
): { model: string | null } | null {
  if (run.errorCode === 'agentModelUnavailable') {
    return { model: automationRunRecordedModel(run.errorParams) }
  }
  if (run.errorCode != null || run.error === null || runsIn === 'chat') {
    return null
  }
  return storedSentenceModel(run.error)
}
