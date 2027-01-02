export const CONVERSATION_TRANSFER_AGENTS = ['claude', 'codex'] as const
export type ConversationTransferAgent = (typeof CONVERSATION_TRANSFER_AGENTS)[number]

export function isConversationTransferAgent(agent: unknown): agent is ConversationTransferAgent {
  return CONVERSATION_TRANSFER_AGENTS.some((candidate) => candidate === agent)
}

export const CONVERSATION_TRANSFER_CHUNK_MAX_BYTES = 256 * 1024
export const CONVERSATION_TRANSFER_MAX_BYTES = 256 * 1024 * 1024
export const CONVERSATION_TRANSFER_MAX_FILES = 4000

/** The transcript is `''`; the only other files are direct children of Claude's session folders. */
export const CONVERSATION_TRANSFER_FILE_NAME =
  /^(?:|(?:tool-results|subagents)\/[A-Za-z0-9_][A-Za-z0-9._-]{0,127})$/

export type ConversationTransferFile = { name: string; size: number }

export type ConversationExport = {
  exportId: string
  agent: ConversationTransferAgent
  providerSessionId: string
  files: ConversationTransferFile[]
}
