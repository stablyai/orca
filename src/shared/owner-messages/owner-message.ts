// What an agent writes for its owner to read in Activity: a question that can wait, or a note that needs no answer.
import { BOT_ITEM_LIMITS } from '../bots/items/bot-items'

export const OWNER_MESSAGE_KINDS = ['question', 'note'] as const
export type OwnerMessageKind = (typeof OWNER_MESSAGE_KINDS)[number]

export const OWNER_MESSAGE_LIMITS = {
  title: BOT_ITEM_LIMITS.title,
  body: BOT_ITEM_LIMITS.description
} as const

/** The agent's own calls act as the session that makes them, so the host verifies that session. */
export const OWNER_MESSAGE_AGENT_METHOD_NAMES = [
  'ownerMessages.add',
  'ownerMessages.list',
  'ownerMessages.remove'
] as const

export type OwnerMessage = {
  id: string
  kind: OwnerMessageKind
  worktreeId: string | null
  /** The pane that wrote it; for a chat, the owner's list gives the address it has now. */
  paneKey: string | null
  orcaSessionId: string | null
  title: string
  /** Markdown; empty for none. */
  body: string
  createdAt: number
  /** The agent and model that wrote it, as raw ids noted when it did; display only. */
  agent: string | null
  model: string | null
}
