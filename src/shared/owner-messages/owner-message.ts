export const OWNER_MESSAGE_KINDS = ['question', 'note'] as const
export type OwnerMessageKind = (typeof OWNER_MESSAGE_KINDS)[number]

export const OWNER_MESSAGE_KIND_STATES = {
  question: { states: ['open', 'answered', 'removed'], agentStates: ['open', 'answered'] },
  note: { states: ['open', 'read', 'removed'], agentStates: ['open'] }
} as const

export type OwnerMessageState =
  (typeof OWNER_MESSAGE_KIND_STATES)[OwnerMessageKind]['states'][number]

export const OWNER_MESSAGE_LIMITS = {
  title: 200,
  body: 20_000,
  answer: 20_000,
  openPerAuthor: 20,
  clearBatch: 1_000
} as const

export const OWNER_MESSAGE_AGENT_METHOD_NAMES = [
  'ownerMessages.add',
  'ownerMessages.update',
  'ownerMessages.list',
  'ownerMessages.remove'
] as const

export const QUESTION_MAIL_SENDER = 'orca:questions'

export type OwnerQuestionReplies = {
  options: { label: string; detail?: string }[]
  recommended?: number
}

export type OwnerMessage = {
  id: string
  kind: OwnerMessageKind
  worktreeId: string | null
  paneKey: string | null
  orcaSessionId: string | null
  title: string
  body: string
  createdAt: number
  state: OwnerMessageState
  revision: number
  updatedAt: number
  closedAt: number | null
  closedBy: 'agent' | 'owner' | null
  replies: OwnerQuestionReplies | null
  answerText: string | null
  closeNote: string | null
  agent: string | null
  model: string | null
}

export type OwnerMessageAuthor = Pick<OwnerMessage, 'worktreeId' | 'paneKey' | 'orcaSessionId'>

export type ArchivedOwnerMessage = OwnerMessage & {
  closedAt: number
  closedBy: 'agent' | 'owner'
  bodyCut: boolean
}

export type OwnerMessageArchiveCursor = { closedAt: number; id: string }

export type OwnerMessageArchive = { messages: ArchivedOwnerMessage[]; truncated: boolean }

export type OwnerMessageArchiveSource = {
  worktreeId: string | null
  count: number
  newestClosedAt: number
}

export const OWNER_MESSAGE_ARCHIVE_PAGE = 200
export const OWNER_MESSAGE_ARCHIVE_LIMIT_MAX = 1000
export const OWNER_MESSAGE_ARCHIVE_PREVIEW_CHARS = 1500

export const OWNER_MESSAGE_RETENTION_DAY_CHOICES = [30, 90, 365] as const

export function ownerMessageRetentionDays(value: number | null | undefined): number | null {
  if (value === null) {
    return null
  }
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 90
}
