import type { AgentType } from '../agent-status/contracts/agent-status-types'

export type AgentPopup = {
  id: number
  title: string
  body: string
  agentType?: AgentType
  agentLabel?: string
  workspace?: string
  status?: string
  appLabel: string
  closeLabel: string
  state: 'input' | 'complete' | 'failed' | 'other'
}

export type AgentPopupHost = {
  subscribe: (listener: (cards: AgentPopup[], revision: number) => void) => void
  fit: (revision: number, height: number) => void
  open: (id: number) => void
  dismiss: (id: number) => void
}
