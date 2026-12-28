// Where an automation's work starts, by pane key.
import type { Automation } from '../../automations/automation-definition'
import { chatPaneKey } from '../../agent-session/view/chat-pane-address'
import type { BotActivityInput, BotActivityOrigin } from '../work/bot-activity-model'

export function automationOriginsByPaneKey(
  input: Pick<BotActivityInput, 'runs' | 'automationChats'>,
  automationById: ReadonlyMap<string, Automation>
): {
  originByPaneKey: Map<string, BotActivityOrigin>
  automationBySessionId: Map<string, Automation>
} {
  const originByPaneKey = new Map<string, BotActivityOrigin>()
  const automationBySessionId = new Map<string, Automation>()
  for (const run of input.runs) {
    const automation = automationById.get(run.automationId)
    if (!automation) {
      continue
    }
    if (run.chatSessionId) {
      automationBySessionId.set(run.chatSessionId, automation)
      // A run's chat has no tab, so its workers find it by its status row's key.
      originByPaneKey.set(chatPaneKey(run.chatSessionId), {
        kind: 'automation',
        name: automation.name
      })
    }
    if (run.terminalPaneKey) {
      originByPaneKey.set(run.terminalPaneKey, { kind: 'automation', name: automation.name })
    }
  }
  for (const [sessionId, name] of input.automationChats ?? []) {
    originByPaneKey.set(chatPaneKey(sessionId), { kind: 'automation', name })
  }
  return { originByPaneKey, automationBySessionId }
}
