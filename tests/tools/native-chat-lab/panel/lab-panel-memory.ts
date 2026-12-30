import type { LabAgentId } from '../scenarios/lab-contract'
import type { LabControls } from './lab-connection'

const KEY = 'chat-lab-panel'

type PanelMemory = { agent?: LabAgentId; scenario?: string; controls?: LabControls }

/** What the panel showed before a page reload; the chat and its agent live through one. */
export function recallPanel(): PanelMemory {
  // Only `rememberPanel` writes this key.
  const memory: PanelMemory = JSON.parse(sessionStorage.getItem(KEY) ?? '{}')
  return memory
}

export function rememberPanel(memory: PanelMemory): void {
  sessionStorage.setItem(KEY, JSON.stringify({ ...recallPanel(), ...memory }))
}
