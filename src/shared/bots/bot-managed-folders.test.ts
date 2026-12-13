import { describe, expect, it } from 'vitest'
import {
  addBotManagedFolders,
  BOT_MAX_MANAGED_FOLDERS,
  normalizeBotManagedFolders,
  removeBotManagedFolder
} from './bot-managed-folders'

describe('bot-managed-folders', () => {
  it('trims trailing slashes, preserves roots and POSIX whitespace/backslashes, and deduplicates folders', () => {
    expect(
      normalizeBotManagedFolders([
        '/Users/dev/project/',
        '/Users/dev/project',
        '/tmp/project ',
        '/tmp/project\\',
        '/',
        '///',
        'C:\\',
        'C:\\Users\\dev\\',
        '   '
      ])
    ).toEqual([
      '/Users/dev/project',
      '/tmp/project ',
      '/tmp/project\\',
      '/',
      'C:\\',
      'C:\\Users\\dev'
    ])
  })

  it('adds new folders without duplicates and respects the maximum cap', () => {
    const many = Array.from({ length: BOT_MAX_MANAGED_FOLDERS + 5 }, (_, i) => `/tmp/folder-${i}`)
    const added = addBotManagedFolders(['/tmp/folder-0'], many)
    expect(added).toHaveLength(BOT_MAX_MANAGED_FOLDERS)
    expect(added[0]).toBe('/tmp/folder-0')
  })

  it('removes a folder matching with or without trailing slashes', () => {
    expect(removeBotManagedFolder(['/Users/dev/a', '/Users/dev/b'], '/Users/dev/a/')).toEqual([
      '/Users/dev/b'
    ])
  })
})
