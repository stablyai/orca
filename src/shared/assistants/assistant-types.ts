import type { TuiAgent } from '../agent-launch/catalog/tui-agent'

/** A native-chat agent pinned to the sidebar; its chats live in a folder workspace on a folder the
 *  user chose, kept in the hidden Assistants project group. */
export type AssistantRecord = {
  id: string
  agent: TuiAgent
  folderWorkspaceId: string
}

export type AssistantSettings = {
  /** Pinned assistants, in sidebar order. */
  assistants?: AssistantRecord[]
}

export type AssistantAddArgs = { agent: TuiAgent; folderPath: string }
export type AssistantRemoveArgs = { id: string }

/** One conversation in an assistant's folder, by its live session after any /clear, newest first. */
export type AssistantChatRow = {
  sessionId: string
  title: string | null
  lastActivityAt: number
  lastAsked: string | null
  /** Has a tab now; a closed one reopens through `assistants:openChat`. */
  open: boolean
}
