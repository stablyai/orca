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
