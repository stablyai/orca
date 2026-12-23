import { describe, expect, it } from 'vitest'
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
})
