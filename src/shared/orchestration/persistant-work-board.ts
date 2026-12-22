/** Wire types for Persistant Work records and the work board, shared by the runtime and the UI. */
export type PersistantWorkState =
  | 'proposed'
  | 'active'
  | 'blocked'
  | 'review'
  | 'completed'
  | 'failed'
  | 'paused'
  | 'archived'

export const PERSISTANT_WORK_STATES: readonly PersistantWorkState[] = [
  'proposed',
  'active',
  'blocked',
  'review',
  'completed',
  'failed',
  'paused',
  'archived'
]

export type PersistantWork = {
  id: string
  project: string | null
  title: string
  objective: string
  acceptance: string
  authority: string
  state: PersistantWorkState
  ownerDispatchId: string | null
  revision: number
  createdAt: number
  updatedAt: number
}

/** What the person has to do about a work: answer, wait, or look at the result. */
export type PersistantWorkBoardGroup = 'needs-you' | 'running' | 'done'

export type PersistantWorkBoardItem = {
  work: PersistantWork
  group: PersistantWorkBoardGroup
  /** Chat sessions that discuss or supervise this work, newest binding first. */
  sessionIds: string[]
  workers: { total: number; running: number; failed: number }
  progress: { text: string; at: number } | null
  decisions: { id: string; question: string; options: string[] }[]
  lastActivityAt: number
}

/** Deterministic management facts derived from the persisted work board. */
export type PersistantManagementSummary = {
  generatedAt: number
  total: number
  running: number
  needsYou: number
  blocked: number
  failed: number
  completed: number
  stale: number
  topAttention: {
    workId: string
    title: string
    reason: 'decision' | 'failed' | 'blocked' | 'stale'
    lastActivityAt: number
  }[]
}
