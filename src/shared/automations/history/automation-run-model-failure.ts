import { AGENT_SESSION_FAILURE_COPY as CHAT } from '../../agent-session/failures/agent-session-failure-copy'
import type { AutomationRunFailureCodeFields } from './automation-run-failure-copy'

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// The Chat's own model sentences, which runs stored before they had a code. Built from the Chat's
// templates, so a wording change there cannot slip past this.
const STORED_MODEL_SENTENCES = (['modelUnavailable', 'modelUnavailableUpdate'] as const).map(
  (id) => {
    let agentSeen = false
    const source = escapeRegExp(CHAT[id]).replace(/\\\{\\\{(\w+)\\\}\\\}/g, (_match, name) => {
      if (name === 'agent') {
        const group = agentSeen ? '\\k<agent>' : '(?<agent>.+?)'
        agentSeen = true
        return group
      }
      return name === 'detail' ? '(?<model>.+?)' : '.+?'
    })
    return new RegExp(`^${source}$`)
  }
)

type RunFailureFields = {
  error: string | null
  errorCode?: string | null
  errorParams?: AutomationRunFailureCodeFields['errorParams'] | null
}

/** The model an `agentModelUnavailable` run recorded; null when it recorded none. */
export function automationRunRecordedModel(params: RunFailureFields['errorParams']): string | null {
  const model = params?.model
  return typeof model === 'string' && model ? model : null
}

/** The run failed because its agent could not use its model; `model` is null when unrecorded.
 *  Null for any other failure, and for a newer code this build does not know. */
export function automationRunModelFailure(run: RunFailureFields): { model: string | null } | null {
  if (run.errorCode === 'agentModelUnavailable') {
    return { model: automationRunRecordedModel(run.errorParams) }
  }
  if (run.errorCode != null || run.error === null) {
    return null
  }
  for (const sentence of STORED_MODEL_SENTENCES) {
    const model = sentence.exec(run.error)?.groups?.model
    if (model) {
      return { model: model === CHAT.selectedModel ? null : model }
    }
  }
  return null
}
