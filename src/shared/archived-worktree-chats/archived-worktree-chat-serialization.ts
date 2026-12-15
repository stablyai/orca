import { isAiVaultAgent } from '../ai-vault/contracts/ai-vault-types'
import { LOCAL_EXECUTION_HOST_ID, normalizeExecutionHostId } from '../execution-host/execution-host'
import type {
  ArchivedWorktreeChatEntry,
  ArchivedWorktreeChatFallbackPreview,
  ArchivedWorktreeChatStoreSnapshot
} from './archived-worktree-chat-types'

export const ARCHIVED_WORKTREE_CHATS_SCHEMA_VERSION = 1 as const
export const MAX_ARCHIVED_WORKTREE_CHAT_ENTRIES = 2000

const MAX_TITLE_LENGTH = 240
const MAX_FALLBACK_TEXT_LENGTH = 2000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readOptionalTrimmedString(value: unknown, maxLength?: number): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  if (!trimmed) {
    return null
  }
  return maxLength && trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed
}

function readFiniteTimestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : null
}

function parseFallbackPreview(value: unknown): ArchivedWorktreeChatFallbackPreview | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const firstUserPrompt =
    readOptionalTrimmedString(value.firstUserPrompt, MAX_FALLBACK_TEXT_LENGTH) ?? undefined
  const lastAssistantExcerpt =
    readOptionalTrimmedString(value.lastAssistantExcerpt, MAX_FALLBACK_TEXT_LENGTH) ?? undefined
  const messageCount =
    typeof value.messageCount === 'number' &&
    Number.isFinite(value.messageCount) &&
    value.messageCount >= 0
      ? Math.trunc(value.messageCount)
      : undefined
  if (!firstUserPrompt && !lastAssistantExcerpt && messageCount === undefined) {
    return undefined
  }
  return {
    ...(firstUserPrompt ? { firstUserPrompt } : {}),
    ...(lastAssistantExcerpt ? { lastAssistantExcerpt } : {}),
    ...(messageCount !== undefined ? { messageCount } : {})
  }
}

export function buildArchivedWorktreeChatId(args: {
  executionHostId: string
  agent: string
  providerSessionId?: string | null
  orcaJournalSessionId?: string | null
  tabId?: string | null
}): string {
  const uniquePart =
    args.providerSessionId?.trim() ||
    args.orcaJournalSessionId?.trim() ||
    args.tabId?.trim() ||
    'unknown'
  return `${args.executionHostId}:${args.agent}:${uniquePart}`
}

export function parseArchivedWorktreeChatEntry(value: unknown): ArchivedWorktreeChatEntry | null {
  if (!isRecord(value)) {
    return null
  }
  const repoId = readOptionalTrimmedString(value.repoId)
  const agent = value.agent
  if (!repoId || !isAiVaultAgent(agent)) {
    return null
  }
  const executionHostId =
    normalizeExecutionHostId(
      typeof value.executionHostId === 'string' ? value.executionHostId : null
    ) ?? LOCAL_EXECUTION_HOST_ID
  const providerSessionId = readOptionalTrimmedString(value.providerSessionId)
  const orcaJournalSessionId = readOptionalTrimmedString(value.orcaJournalSessionId)
  const transcriptFilePath = readOptionalTrimmedString(value.transcriptFilePath)
  const id =
    readOptionalTrimmedString(value.id) ??
    buildArchivedWorktreeChatId({
      executionHostId,
      agent,
      providerSessionId,
      orcaJournalSessionId
    })
  const originWorktreeName = readOptionalTrimmedString(value.originWorktreeName, MAX_TITLE_LENGTH)
  const title =
    readOptionalTrimmedString(value.title, MAX_TITLE_LENGTH) ??
    originWorktreeName ??
    `${agent} chat`
  const archivedAt = readFiniteTimestamp(value.archivedAt)
  if (archivedAt === null) {
    return null
  }
  const lastActivityAt = readFiniteTimestamp(value.lastActivityAt)
  const lastResumedAt = readFiniteTimestamp(value.lastResumedAt)
  const fallbackPreview = parseFallbackPreview(value.fallbackPreview)
  return {
    id,
    repoId,
    executionHostId,
    agent,
    providerSessionId,
    orcaJournalSessionId,
    transcriptFilePath,
    title,
    originWorktreeName: originWorktreeName ?? title,
    originBranch: readOptionalTrimmedString(value.originBranch, MAX_TITLE_LENGTH),
    originPath: readOptionalTrimmedString(value.originPath),
    archivedAt,
    lastActivityAt,
    ...(lastResumedAt !== null ? { lastResumedAt } : {}),
    ...(fallbackPreview ? { fallbackPreview } : {})
  }
}

export function sortArchivedWorktreeChatEntries(
  entries: readonly ArchivedWorktreeChatEntry[]
): ArchivedWorktreeChatEntry[] {
  return [...entries].sort((a, b) => {
    if (b.archivedAt !== a.archivedAt) {
      return b.archivedAt - a.archivedAt
    }
    const aActivity = a.lastActivityAt ?? 0
    const bActivity = b.lastActivityAt ?? 0
    if (bActivity !== aActivity) {
      return bActivity - aActivity
    }
    return a.id.localeCompare(b.id)
  })
}

export function upsertArchivedWorktreeChatEntries(
  existing: readonly ArchivedWorktreeChatEntry[],
  incoming: readonly ArchivedWorktreeChatEntry[]
): ArchivedWorktreeChatEntry[] {
  if (incoming.length === 0) {
    return [...existing]
  }
  const byId = new Map<string, ArchivedWorktreeChatEntry>()
  for (const entry of existing) {
    byId.set(entry.id, entry)
  }
  for (const next of incoming) {
    const previous = byId.get(next.id)
    if (!previous) {
      byId.set(next.id, next)
      continue
    }
    const mergedFallback =
      next.fallbackPreview || previous.fallbackPreview
        ? {
            ...previous.fallbackPreview,
            ...next.fallbackPreview
          }
        : undefined
    const lastResumedAt =
      next.lastResumedAt !== undefined || previous.lastResumedAt !== undefined
        ? Math.max(next.lastResumedAt ?? 0, previous.lastResumedAt ?? 0)
        : undefined
    byId.set(next.id, {
      ...previous,
      ...next,
      providerSessionId: next.providerSessionId ?? previous.providerSessionId,
      orcaJournalSessionId: next.orcaJournalSessionId ?? previous.orcaJournalSessionId,
      transcriptFilePath: next.transcriptFilePath ?? previous.transcriptFilePath,
      archivedAt: Math.max(previous.archivedAt, next.archivedAt),
      lastActivityAt:
        next.lastActivityAt !== null || previous.lastActivityAt !== null
          ? Math.max(next.lastActivityAt ?? 0, previous.lastActivityAt ?? 0)
          : null,
      ...(lastResumedAt !== undefined ? { lastResumedAt } : {}),
      ...(mergedFallback ? { fallbackPreview: mergedFallback } : {})
    })
  }
  return sortArchivedWorktreeChatEntries(Array.from(byId.values())).slice(
    0,
    MAX_ARCHIVED_WORKTREE_CHAT_ENTRIES
  )
}

export function parseArchivedWorktreeChatStoreSnapshot(
  raw: unknown
): ArchivedWorktreeChatStoreSnapshot {
  if (!isRecord(raw) || !Array.isArray(raw.entries)) {
    return { version: ARCHIVED_WORKTREE_CHATS_SCHEMA_VERSION, entries: [] }
  }
  const parsed: ArchivedWorktreeChatEntry[] = []
  for (const item of raw.entries) {
    const entry = parseArchivedWorktreeChatEntry(item)
    if (entry) {
      parsed.push(entry)
    }
  }
  return {
    version: ARCHIVED_WORKTREE_CHATS_SCHEMA_VERSION,
    entries: upsertArchivedWorktreeChatEntries([], parsed)
  }
}

export function serializeArchivedWorktreeChatStoreSnapshot(
  entries: readonly ArchivedWorktreeChatEntry[]
): ArchivedWorktreeChatStoreSnapshot {
  return {
    version: ARCHIVED_WORKTREE_CHATS_SCHEMA_VERSION,
    entries: upsertArchivedWorktreeChatEntries([], entries)
  }
}
