export const OWNER_MESSAGE_KINDS = ['question', 'note'] as const
export type OwnerMessageKind = (typeof OWNER_MESSAGE_KINDS)[number]

export const OWNER_MESSAGE_LIMITS = {
  title: 200,
  body: 20_000,
  openPerAuthor: 20,
  clearBatch: 1_000,
  listBytes: 1_048_576
} as const

export const OWNER_MESSAGE_AGENT_METHOD_NAMES = [
  'ownerMessages.add',
  'ownerMessages.list',
  'ownerMessages.remove'
] as const

export type OwnerMessage = {
  id: string
  kind: OwnerMessageKind
  worktreeId: string | null
  paneKey: string | null
  orcaSessionId: string | null
  title: string
  body: string
  createdAt: number
  agent: string | null
  model: string | null
}

export type OwnerMessageList = { messages: OwnerMessage[]; omitted: number }
