import type { AgentSessionWireRefusal } from '../failures/agent-session-wire-refusals'

export type AgentSessionSwitchResult =
  | {
      status: 'completed'
      sessionId: string
      terminal?: string
      sourceRetained?: boolean
      startupPending?: boolean
    }
  | {
      status: 'present'
      surface?: 'terminal'
      leafId?: string
      sessionId: string
      generation: string
      workspaceId: string
      tabId: string
      agent: 'codex'
      placement?: { groupId?: string; afterTabId?: string }
    }
  | {
      status: 'refused' | 'uncertain'
      refusal: AgentSessionWireRefusal
      sessionId: string
      failureItemId?: string
    }
