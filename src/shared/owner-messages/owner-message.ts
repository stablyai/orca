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
  /** The agent and model that wrote it, as raw ids noted when it did; display only. */
  agent: string | null
  model: string | null
}

/** A message that is closed: the owner cleared it or its agent removed it. How else it ended is a further field here. */
export type ArchivedOwnerMessage = OwnerMessage & {
  closedAt: number
  closedBy: 'agent' | 'owner'
  /** `body` holds only its first OWNER_MESSAGE_ARCHIVE_PREVIEW_CHARS characters; the rest is read on demand. */
  bodyCut: boolean
}

/** Where a page of the archive starts: after this message, in newest-closed-first order. */
export type OwnerMessageArchiveCursor = { closedAt: number; id: string }

/** Newest closed first, then by id; `truncated` says older ones were left out. */
export type OwnerMessageArchive = { messages: ArchivedOwnerMessage[]; truncated: boolean }

/** One workspace's archived messages, all of them, not only the loaded ones. */
export type OwnerMessageArchiveSource = {
  worktreeId: string | null
  count: number
  newestClosedAt: number
}

export const OWNER_MESSAGE_ARCHIVE_PAGE = 200
/** The most archived messages the archive loads, and that one delete may name. */
export const OWNER_MESSAGE_ARCHIVE_LIMIT_MAX = 1000
// Fills the row's 12-line cut at any width the panel takes, so Show more is what reads the rest.
export const OWNER_MESSAGE_ARCHIVE_PREVIEW_CHARS = 1500

/** Days Settings offers to keep archived messages; null keeps them for good. */
export const OWNER_MESSAGE_RETENTION_DAY_CHOICES = [30, 90, 365] as const

/** Days archived messages are kept, or null to keep them; anything but a positive whole number keeps the default of 90. */
export function ownerMessageRetentionDays(value: number | null | undefined): number | null {
  if (value === null) {
    return null
  }
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 90
}
