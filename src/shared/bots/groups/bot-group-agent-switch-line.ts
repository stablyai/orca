import type { AgentJournalRenderItem } from '../../agent-session/journal/agent-session-journal-types'
import { isCrossProviderHarnessSwitchStatus } from '../../agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { NativeChatNoticeLook } from '../../native-chat/transcript/notices/native-chat-notice'

type AgentSwitchLook = Extract<NativeChatNoticeLook, { kind: 'harness-switched' }>

/** A journal's rows by turn. An agent switch belongs to no turn, so the first turn after it takes it. */
export function botGroupTurnRows() {
  const byTurn = new Map<string, AgentJournalRenderItem[]>()
  let agentSwitch: AgentJournalRenderItem | undefined
  const addRow = (turnId: string | undefined, item: AgentJournalRenderItem) => {
    if (isCrossProviderHarnessSwitchStatus(item.body)) {
      agentSwitch = item
    }
    if (!turnId) {
      return
    }
    const rows = byTurn.get(turnId)
    if (rows) {
      rows.push(item)
      return
    }
    byTurn.set(turnId, agentSwitch ? [agentSwitch, item] : [item])
    agentSwitch = undefined
  }
  return { byTurn, addRow }
}

/** The agent switch a room turn began with, drawn above the turn so folding its steps never hides it. */
export function splitBotGroupAgentSwitch(rows: AgentJournalRenderItem[]): {
  agentSwitch: AgentSwitchLook | null
  items: AgentJournalRenderItem[]
} {
  const body = rows.find((item) => isCrossProviderHarnessSwitchStatus(item.body))?.body
  if (body?.kind !== 'status' || !body.harnessSwitch) {
    return { agentSwitch: null, items: rows }
  }
  return {
    agentSwitch: { kind: 'harness-switched', ...body.harnessSwitch, sameAgent: false },
    items: rows.filter((item) => item.body !== body)
  }
}
