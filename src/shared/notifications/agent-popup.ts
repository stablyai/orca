import type { AgentType } from '../agent-status/contracts/agent-status-types'

export type AgentPopupDisplay = { id: number; label: string; primary: boolean }
export type AgentPopupDisplayChoice = 'window' | 'primary' | number
// Electron은 아직 식별할 수 없는 화면에 -1을 부여한다.
export function isAgentPopupDisplayId(id: unknown): id is number {
  return typeof id === 'number' && Number.isSafeInteger(id) && id !== -1
}

export const AGENT_POPUP_POSITIONS = [
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right'
] as const
export type AgentPopupPosition = (typeof AGENT_POPUP_POSITIONS)[number]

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
