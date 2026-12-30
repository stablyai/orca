// Types shared by the simulated agent (Node), the hub (Vite) and the panel (renderer).

export type LabAgentId = 'claude' | 'codex' | 'grok'

export type LabItemKind = 'command' | 'tool' | 'subagent' | 'background' | 'prompt'

/** Something running now, which the panel can finish or fail. */
export type LabItem = { id: string; kind: LabItemKind; label: string }

export type LabSpeed = number | 'instant'

export type LabState = {
  agent: LabAgentId
  /** Orca's id for the chat this simulated agent serves. */
  chatId: string
  status: 'idle' | 'working'
  items: LabItem[]
  speed: LabSpeed
  paused: boolean
  /** Keeps the turn running after its script ends, so more can be stacked on it. */
  holdTurn: boolean
  /** Off: commands, sub-agents and background tasks run until the panel ends them. */
  autoFinish: boolean
  /** The action that answers messages typed in the composer. */
  replyWith: string
  scenario: string | null
}

export type LabCommand =
  /** `openingSent`: the panel already sent the first message, because Orca starts the agent with it. */
  | { kind: 'scenario'; id: string; openingSent: boolean }
  | { kind: 'action'; id: string; openingSent: boolean }
  | { kind: 'settle'; itemId: string; outcome: 'done' | 'failed' }
  | { kind: 'speed'; speed: LabSpeed }
  | { kind: 'pause'; paused: boolean }
  | { kind: 'step' }
  | { kind: 'hold-turn'; on: boolean }
  | { kind: 'auto-finish'; on: boolean }
  | { kind: 'reply-with'; actionId: string }
  | { kind: 'end-turn'; outcome: 'completed' | 'failed' | 'interrupted' }

/** A user message the script wants, which the panel sends through Orca like the composer does. */
/** `images` are paths inside the demo repository. */
export type LabSendRequest = { chatId: string; text: string; images: string[] }

export type AgentToHub =
  | { type: 'state'; state: LabState }
  | { type: 'send'; request: LabSendRequest }
  | { type: 'problem'; chatId: string; message: string }

export type LabChatCommand = { chatId: string; command: LabCommand }

/** `ready`: every command given before the agent started has been delivered. */
export type HubToAgent = { type: 'command'; command: LabCommand } | { type: 'ready' }

export type HubToPanel = AgentToHub | { type: 'gone'; chatId: string }

/** Vite's custom HMR events carry the panel's side of the conversation. */
export const LAB_TO_PANEL = 'chat-lab:to-panel'
export const LAB_FROM_PANEL = 'chat-lab:from-panel'
export type PanelToHub = { type: 'hello' } | ({ type: 'command' } & LabChatCommand)
