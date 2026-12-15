import type { AiVaultAgent } from '../ai-vault/contracts/ai-vault-types'
import type { ExecutionHostId } from '../execution-host/execution-host'

export type ArchivedWorktreeChatFallbackPreview = {
  readonly firstUserPrompt?: string
  readonly lastAssistantExcerpt?: string
  readonly messageCount?: number
}

export type ArchivedWorktreeChatEntry = {
  /** Deduplication key: `${executionHostId}:${agent}:${providerSessionId || orcaJournalSessionId || tabId}` */
  readonly id: string
  readonly repoId: string
  readonly executionHostId: ExecutionHostId
  readonly agent: AiVaultAgent
  readonly providerSessionId: string | null
  readonly orcaJournalSessionId: string | null
  readonly transcriptFilePath: string | null
  readonly title: string
  readonly originWorktreeName: string
  readonly originBranch: string | null
  readonly originPath: string | null
  readonly archivedAt: number
  readonly lastActivityAt: number | null
  readonly lastResumedAt?: number
  readonly fallbackPreview?: ArchivedWorktreeChatFallbackPreview
}

export type ArchivedWorktreeChatStoreSnapshot = {
  readonly version: 1
  readonly entries: readonly ArchivedWorktreeChatEntry[]
}

export type ArchivedWorktreeChatMessageRole = 'user' | 'assistant' | 'system'

export type ArchivedWorktreeChatToolCall = {
  readonly name: string
  readonly inputPreview?: string
  readonly outputPreview?: string
}

export type ArchivedWorktreeChatMessage = {
  readonly id: string
  readonly role: ArchivedWorktreeChatMessageRole
  readonly text: string
  readonly thinking?: string
  readonly timestamp?: string
  readonly toolCalls?: readonly ArchivedWorktreeChatToolCall[]
}

export type ArchivedWorktreeChatTranscriptSource = 'journal' | 'transcript' | 'fallback'

export type ArchivedWorktreeChatTranscriptReadArgs = {
  readonly executionHostId: ExecutionHostId
  readonly agent: AiVaultAgent
  readonly providerSessionId: string | null
  readonly orcaJournalSessionId: string | null
  readonly transcriptFilePath: string | null
  readonly fallbackPreview?: ArchivedWorktreeChatFallbackPreview
  readonly limit?: number
}

export type ArchivedWorktreeChatTranscriptReadResult = {
  readonly source: ArchivedWorktreeChatTranscriptSource
  readonly messages: readonly ArchivedWorktreeChatMessage[]
  readonly hasMore?: boolean
  readonly notice?: 'remote-host-fallback' | 'source-unavailable'
  readonly error?: string
}

export type ArchivedWorktreeChatResumeTargetMode =
  | 'new-worktree'
  | 'primary-worktree'
  | 'current-worktree'

export type ArchivedWorktreeChatResumePreparationArgs = {
  readonly executionHostId: ExecutionHostId
  readonly agent: AiVaultAgent
  readonly providerSessionId: string | null
  readonly transcriptFilePath: string | null
  readonly originPath: string | null
  readonly targetPath: string
}

export type ArchivedWorktreeChatResumePreparationResult = {
  readonly strategy: 'native' | 'remapped' | 'context-fallback'
  readonly sessionId?: string
  readonly filePath?: string
  readonly reason?: string
}
