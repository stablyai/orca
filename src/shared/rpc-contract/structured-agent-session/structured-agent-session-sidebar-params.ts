import { z } from 'zod'
import type { RuntimeListingHostScope } from '../../execution-host/runtime-listing-host-scope'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { SessionId } from './structured-agent-session-identifiers'

export const ListSidebarChatsParams = lazyZodSchema(() =>
  z.strictObject({
    worktreeId: z.string().min(1).max(8192).optional(),
    includeArchived: z.boolean().optional()
  })
)

export const ArchiveChatParams = lazyZodSchema(() => z.strictObject({ sessionId: SessionId }))

export const UnarchiveChatParams = lazyZodSchema(() => z.strictObject({ sessionId: SessionId }))

export type AgentSessionSidebarChatRow = {
  sessionId: string
  worktreeId: string
  workspace?: string
  repo?: string
  provider: string
  title: string
  openTab: boolean
  archived: boolean
  archivedAt?: number
  ephemeral: boolean
  launchedByAgent: boolean
  parentSessionId: string | null
  state?: string
  updatedAt: number
  lastActivityAt: number
}

export type AgentSessionSidebarListResult = {
  chats: AgentSessionSidebarChatRow[]
  hostScope?: RuntimeListingHostScope
}

export type AgentSessionArchiveResult = {
  sessionId: string
  worktreeId: string
  archived: true
  closed: boolean
  alreadyArchived: boolean
}

export type AgentSessionUnarchiveResult = {
  sessionId: string
  worktreeId: string
  archived: false
  alreadyUnarchived: boolean
}
