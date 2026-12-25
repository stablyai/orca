import { describe, expect, it } from 'vitest'
import type { AiVaultSession, AiVaultSort, AiVaultSortDirection } from '../contracts/ai-vault-types'
import type { AiVaultSessionFilterState } from './ai-vault-session-filters'
import {
  filterAiVaultSessions,
  matchesAiVaultQueryOperators,
  parseVaultQuery
} from './ai-vault-session-filters'
import { aiVaultSessionAt } from './ai-vault-session-test-fixture'

const decomposedCafe = '/Users/me/Café'.normalize('NFD')
const decomposedKorean = '/Users/me/한글'.normalize('NFD')

describe('matchesAiVaultQueryOperators', () => {
  it('matches composed repo and path terms against macOS-decomposed paths', () => {
    const target = {
      cwd: decomposedCafe,
      filePath: `${decomposedKorean}/notes.md`,
      repoLabel: 'Café'.normalize('NFD')
    }
    const match = (query: string): boolean =>
      matchesAiVaultQueryOperators(target, parseVaultQuery(query))

    expect(match('repo:café')).toBe(true)
    expect(match('path:한글')).toBe(true)
    expect(match('path:cafe')).toBe(true)
    expect(match('path:other')).toBe(false)
  })
})

describe('filterAiVaultSessions', () => {
  const filters: Omit<AiVaultSessionFilterState, 'query'> = {
    agents: ['claude'],
    scope: 'all',
    sort: 'updated',
    activeWorktreePaths: [],
    hideEmptySessions: false
  }

  it('matches composed free-text queries against macOS-decomposed paths', () => {
    const session = aiVaultSessionAt(decomposedCafe)
    const match = (query: string): string[] =>
      filterAiVaultSessions([session], { ...filters, query }).map((entry) => entry.id)

    expect(match('café')).toEqual([session.id])
    expect(match('cafe')).toEqual([session.id])
    expect(match('other')).toEqual([])
  })

  it('sorts names naturally and keeps empty titles and unreadable times last in both directions', () => {
    const session = (id: string, title: string, updatedAt: string): AiVaultSession => ({
      ...aiVaultSessionAt(`/s/${id}`),
      id,
      title,
      updatedAt,
      modifiedAt: updatedAt
    })
    const sessions = [
      session('untitled-old', '  ', '2026-01-01T00:00:00Z'),
      session('chat-10', 'chat 10', '2026-01-03T00:00:00Z'),
      session('alpha-old', 'alpha', '2026-01-02T00:00:00Z'),
      session('broken-time', 'Beta', 'not a date'),
      session('chat-2', 'Chat 2', '2026-01-05T00:00:00Z'),
      session('untitled-new', '', '2026-01-06T00:00:00Z'),
      session('alpha-new', 'Alpha', '2026-01-04T00:00:00Z')
    ]
    const order = (sort: AiVaultSort, sortDirection?: AiVaultSortDirection): string[] =>
      filterAiVaultSessions(sessions, { ...filters, query: '', sort, sortDirection }).map(
        (entry) => entry.id
      )
    expect(order('name')).toEqual([
      'alpha-new',
      'alpha-old',
      'broken-time',
      'chat-2',
      'chat-10',
      'untitled-new',
      'untitled-old'
    ])
    expect(order('name', 'desc')).toEqual([
      'chat-10',
      'chat-2',
      'broken-time',
      'alpha-new',
      'alpha-old',
      'untitled-new',
      'untitled-old'
    ])
    expect(order('updated')).toEqual([
      'untitled-new',
      'chat-2',
      'alpha-new',
      'chat-10',
      'alpha-old',
      'untitled-old',
      'broken-time'
    ])
    expect(order('updated', 'asc')).toEqual([
      'untitled-old',
      'alpha-old',
      'chat-10',
      'alpha-new',
      'chat-2',
      'untitled-new',
      'broken-time'
    ])
  })
})
