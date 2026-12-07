import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../execution-host/execution-host'
import {
  buildArchivedWorktreeChatId,
  parseArchivedWorktreeChatStoreSnapshot,
  serializeArchivedWorktreeChatStoreSnapshot,
  upsertArchivedWorktreeChatEntries
} from './archived-worktree-chat-serialization'
import type { ArchivedWorktreeChatEntry } from './archived-worktree-chat-types'

function makeEntry(overrides: Partial<ArchivedWorktreeChatEntry> = {}): ArchivedWorktreeChatEntry {
  return {
    id: buildArchivedWorktreeChatId({
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      agent: 'claude',
      providerSessionId: 'sess-1'
    }),
    repoId: 'repo-1',
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    agent: 'claude',
    providerSessionId: 'sess-1',
    orcaJournalSessionId: 'journal-1',
    transcriptFilePath: '/tmp/sess-1.jsonl',
    title: 'Fix auth redirect',
    originWorktreeName: 'fix-auth',
    originBranch: 'fix/auth-redirect',
    originPath: '/workspaces/repo/fix-auth',
    archivedAt: 1_700_000_000_000,
    lastActivityAt: 1_699_999_900_000,
    ...overrides
  }
}

describe('archived-worktree-chat-serialization', () => {
  it('round-trips valid snapshots and drops corrupted entries without failing', () => {
    const valid = makeEntry({
      lastResumedAt: 1_700_000_100_000,
      fallbackPreview: {
        firstUserPrompt: 'Please fix login',
        lastAssistantExcerpt: 'Updated redirect handling.',
        messageCount: 6
      }
    })
    const serialized = serializeArchivedWorktreeChatStoreSnapshot([valid])
    const reparsed = parseArchivedWorktreeChatStoreSnapshot({
      version: 1,
      entries: [
        ...serialized.entries,
        null,
        { id: 'bad-agent', repoId: 'repo-1', agent: 'not-real', archivedAt: 10 },
        { id: 'missing-ts', repoId: 'repo-1', agent: 'claude' }
      ]
    })

    expect(reparsed.version).toBe(1)
    expect(reparsed.entries).toEqual([valid])
  })

  it('deduplicates by id, preserves existing metadata and lastResumedAt, and sorts newest first', () => {
    const older = makeEntry({
      id: 'local:claude:sess-old',
      providerSessionId: 'sess-old',
      archivedAt: 1000,
      lastResumedAt: 1500,
      transcriptFilePath: '/old/path.jsonl'
    })
    const newer = makeEntry({
      id: 'local:codex:sess-new',
      agent: 'codex',
      providerSessionId: 'sess-new',
      archivedAt: 2000
    })
    const updatedOlder = makeEntry({
      id: 'local:claude:sess-old',
      providerSessionId: 'sess-old',
      archivedAt: 3000,
      transcriptFilePath: null,
      title: 'Renamed title'
    })

    const merged = upsertArchivedWorktreeChatEntries([older, newer], [updatedOlder])

    expect(merged.map((entry) => entry.id)).toEqual([
      'local:claude:sess-old',
      'local:codex:sess-new'
    ])
    expect(merged[0].title).toBe('Renamed title')
    expect(merged[0].transcriptFilePath).toBe('/old/path.jsonl')
    expect(merged[0].lastResumedAt).toBe(1500)
  })
})
