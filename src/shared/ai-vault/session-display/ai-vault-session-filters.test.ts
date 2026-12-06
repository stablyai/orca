import { describe, expect, it } from 'vitest'
import { AI_VAULT_AGENTS, type AiVaultSession } from '../contracts/ai-vault-types'
import { aiVaultBookmarkKey } from '../bookmarks/ai-vault-bookmarks'
import {
  aiVaultBookmarkNoteMatchesQuery,
  filterAiVaultSessions,
  type AiVaultSessionFilterState
} from './ai-vault-session-filters'

function session(sessionId: string, title: string): AiVaultSession {
  return {
    id: `claude:${sessionId}`,
    executionHostId: 'local',
    agent: 'claude',
    sessionId,
    title,
    cwd: '/repos/app',
    branch: null,
    model: null,
    filePath: `/sessions/${sessionId}.jsonl`,
    codexHome: null,
    createdAt: null,
    updatedAt: null,
    modifiedAt: '2026-06-29T00:00:00.000Z',
    messageCount: 2,
    totalTokens: 10,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: '',
    subagent: null
  }
}

const retry = session('retry', 'Retry failed card payments')
const invoice = session('invoice', 'Render invoice PDFs')
const notes = new Map([[aiVaultBookmarkKey(retry), 'Ask Dana before shipping the backoff']])

function filtered(query: string): string[] {
  const filters: AiVaultSessionFilterState = {
    query,
    agents: AI_VAULT_AGENTS,
    scope: 'all',
    sort: 'updated',
    activeWorktreePaths: [],
    hideEmptySessions: false,
    bookmarkNotes: notes
  }
  return filterAiVaultSessions([retry, invoice], filters).map((row) => row.sessionId)
}

describe('bookmark notes in the session filter', () => {
  it('finds a session by the words of its note', () => {
    expect(filtered('dana')).toEqual(['retry'])
  })

  it('needs every word, across the note and the session together', () => {
    expect(filtered('dana payments')).toEqual(['retry'])
    expect(filtered('dana invoice')).toEqual([])
  })
})

describe('bookmark notes joining full-text results', () => {
  it('joins a session only when its note holds one of the words', () => {
    const note = notes.get(aiVaultBookmarkKey(retry)) ?? ''
    expect(aiVaultBookmarkNoteMatchesQuery(retry, note, 'dana payments')).toBe(true)
    // Matched by its title alone: the host's own results already cover that.
    expect(aiVaultBookmarkNoteMatchesQuery(retry, note, 'payments')).toBe(false)
    expect(aiVaultBookmarkNoteMatchesQuery(retry, note, 'dana invoice')).toBe(false)
  })

  it('keeps the query operators', () => {
    const note = notes.get(aiVaultBookmarkKey(retry)) ?? ''
    expect(aiVaultBookmarkNoteMatchesQuery(retry, note, 'dana path:/repos/app')).toBe(true)
    expect(aiVaultBookmarkNoteMatchesQuery(retry, note, 'dana path:/repos/other')).toBe(false)
  })
})
