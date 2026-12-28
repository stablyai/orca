import { describe, expect, it } from 'vitest'
import {
  folderLabel,
  matchesAiVaultQueryOperators,
  parseVaultQuery
} from './ai-vault-session-filters'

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
})
