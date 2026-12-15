// What an agent session keeps for its owner on the owner inbox: questions it waits on. The owner's answer
// comes back to the session as mail from QUESTION_MAIL_SENDER.
import { BOT_ITEM_LIMITS } from '../bots/bot-items'
import type { BotItemAsk } from '../bots/bot-item-ask'

/**
 * Each kind of entry an agent session keeps for its owner: the namespace of its agent calls, its states,
 * which of them its asker still lists, and the state the owner settles it to.
 */
export const OWNER_INBOX_KIND_SPECS = {
  question: {
    plural: 'questions',
    states: ['open', 'answered', 'removed'],
    // A question stays until the agent removes it, answered or not.
    askerStates: ['open', 'answered']
  }
} as const

export type OwnerInboxKind = keyof typeof OWNER_INBOX_KIND_SPECS
type StateOf<K extends OwnerInboxKind> = (typeof OWNER_INBOX_KIND_SPECS)[K]['states'][number]
export type QuestionState = StateOf<'question'>
export type OwnerInboxState = QuestionState

export const OWNER_INBOX_LIMITS = {
  title: BOT_ITEM_LIMITS.title,
  body: BOT_ITEM_LIMITS.description,
  answer: BOT_ITEM_LIMITS.description
} as const

const AGENT_VERBS = ['add', 'update', 'remove', 'list'] as const

/** An agent's own calls act as the session that makes them, so the host verifies that session. */
export const OWNER_INBOX_AGENT_METHOD_NAMES: readonly string[] = Object.values(
  OWNER_INBOX_KIND_SPECS
).flatMap(({ plural }) => AGENT_VERBS.map((verb) => `${plural}.${verb}`))

/** The sender an owner's answer is mailed from. Only Orca writes it. */
export const QUESTION_MAIL_SENDER = 'orca:questions'

/** Who took an entry out of the owner's feed first: the owner (answered or archived unanswered) or its agent. */
export type OwnerInboxCloser = 'agent' | 'owner'

type OwnerInboxEntryBase = {
  id: string
  worktreeId: string | null
  paneKey: string | null
  orcaSessionId: string | null
  title: string
  body: string
  createdAt: number
  updatedAt: number
  /** When it left the feed; a later removal by its agent keeps it. */
  closedAt: number | null
  closedBy: OwnerInboxCloser | null
  /** Counts the changes its agent made to the words; an owner's answer or archive names the one it read. */
  revision: number
  /** The agent and model that wrote it, as raw ids noted when it did; display only. Absent from older hosts. */
  agent?: string | null
  model?: string | null
}

export type QuestionEntry = OwnerInboxEntryBase & {
  kind: 'question'
  state: QuestionState
  /** The quick replies, as one decision whose prompt is the title. */
  ask: BotItemAsk | null
  answerText: string | null
  /** The agent's words when it removed the question. */
  closeNote: string | null
}

export type OwnerInboxEntry = QuestionEntry

/** A question its owner archived without answering, which mails the agent nothing. */
export function isDismissedQuestion(entry: OwnerInboxEntry): boolean {
  return (
    entry.kind === 'question' &&
    entry.state === 'removed' &&
    entry.closedBy === 'owner' &&
    entry.answerText === null
  )
}

/** Where the inbox changed, so a reader of one workspace knows whether to read again; null is any. */
export type OwnerInboxChange = Pick<OwnerInboxEntry, 'worktreeId'>

/** A change readers of every workspace re-read for. */
export const ANY_WORKSPACE_CHANGE: OwnerInboxChange = { worktreeId: null }

/** What `inbox.owner.list` answers with: the questions waiting, oldest first. */
export type OwnerInboxList = {
  feed: OwnerInboxEntry[]
}
