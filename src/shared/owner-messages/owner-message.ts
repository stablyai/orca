// What an agent writes for its owner to read in Activity: a question that can wait, or a note that needs no answer.
// The owner's answer to a question comes back to the agent launch that asked, as mail from QUESTION_MAIL_SENDER.
import { BOT_ITEM_LIMITS } from '../bots/items/bot-items'

export const OWNER_MESSAGE_KINDS = ['question', 'note'] as const
export type OwnerMessageKind = (typeof OWNER_MESSAGE_KINDS)[number]

/** Each kind's states, and which of them its agent still lists without `--all`. */
export const OWNER_MESSAGE_KIND_STATES = {
  // A question stays with its agent until it removes it, answered or not.
  question: { states: ['open', 'answered', 'removed'], agentStates: ['open', 'answered'] },
  // A note stays with its agent until the owner reads it.
  note: { states: ['open', 'read', 'removed'], agentStates: ['open'] }
} as const

export type OwnerMessageState =
  (typeof OWNER_MESSAGE_KIND_STATES)[OwnerMessageKind]['states'][number]

export const OWNER_MESSAGE_LIMITS = {
  title: BOT_ITEM_LIMITS.title,
  body: BOT_ITEM_LIMITS.description,
  answer: BOT_ITEM_LIMITS.description
} as const

/** The agent's own calls act as the session that makes them, so the host verifies that session. */
export const OWNER_MESSAGE_AGENT_METHOD_NAMES = [
  'ownerMessages.add',
  'ownerMessages.update',
  'ownerMessages.list',
  'ownerMessages.remove'
] as const

/** The sender an owner's answer is mailed from. Only Orca writes it. */
export const QUESTION_MAIL_SENDER = 'orca:questions'

/** A question's quick replies, as one decision whose question is the title. */
export type OwnerQuestionReplies = {
  options: { label: string; detail?: string }[]
  /** Index into `options`. */
  recommended?: number
}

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
  state: OwnerMessageState
  /** Counts its agent's changes to the words; the owner's answer names the one it read. */
  revision: number
  updatedAt: number
  /** When it left the owner's list; a later removal by its agent keeps it. */
  closedAt: number | null
  closedBy: 'agent' | 'owner' | null
  /** A question's quick replies; null for a note or a question without them. */
  replies: OwnerQuestionReplies | null
  answerText: string | null
  /** The agent's words when it removed a question. */
  closeNote: string | null
}
