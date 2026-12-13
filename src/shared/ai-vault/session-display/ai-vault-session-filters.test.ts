import { describe, expect, it } from 'vitest'
import { folderLabel } from './ai-vault-session-filters'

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
