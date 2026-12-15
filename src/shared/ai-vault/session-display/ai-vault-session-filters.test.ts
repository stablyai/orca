import { describe, expect, it } from 'vitest'
import type { AiVaultSessionFilterState } from './ai-vault-session-filters'
import {
  filterAiVaultSessions,
  folderLabel,
  matchesAiVaultQueryOperators,
  parseVaultQuery
} from './ai-vault-session-filters'
import { aiVaultSessionAt } from './ai-vault-session-test-fixture'

const decomposedCafe = '/Users/me/Café'.normalize('NFD')
const decomposedKorean = '/Users/me/한글'.normalize('NFD')

describe('folderLabel', () => {
  it('returns the full normalized path across POSIX, Windows, UNC, and NFD spellings', () => {
    expect(folderLabel('/srv/wt/project/app')).toBe('/srv/wt/project/app')
    expect(folderLabel('/srv/team\\name/project/api')).toBe('/srv/team\\name/project/api')
    expect(folderLabel('C:\\Users\\me\\work\\api')).toBe('C:/Users/me/work/api')
    expect(folderLabel('\\\\server\\share\\work\\api')).toBe('//server/share/work/api')
    expect(folderLabel('/Users/me/cafe\u0301/api')).toBe('/Users/me/caf\u00e9/api')
  })

  it('returns Unknown location for null or empty paths', () => {
    expect(folderLabel(null)).toBe('Unknown location')
    expect(folderLabel('')).toBe('Unknown location')
  })
})

describe('matchesAiVaultQueryOperators', () => {
  it('uses the trailing two path segments as the repo fallback rather than parent directories', () => {
    const target = { cwd: '/home/alice/project/api', filePath: '/sessions/1.jsonl' }
    const match = (query: string): boolean =>
      matchesAiVaultQueryOperators(target, parseVaultQuery(query))

    expect(match('repo:alice')).toBe(false)
    expect(match('repo:project/api')).toBe(true)
    expect(match('path:alice')).toBe(true)
  })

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
