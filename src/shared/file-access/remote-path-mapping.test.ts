import { describe, expect, it } from 'vitest'
import {
  isValidRemotePathMapping,
  isValidRemotePathMappingHostId,
  isValidRemotePathPrefix,
  normalizeRemotePathMappings,
  resolveRemotePathMapping,
  type RemotePathMapping
} from './remote-path-mapping'

const WIN_HOST = 'runtime:win-desktop' as const
const LINUX_HOST = 'runtime:linux-box' as const
const SSH_HOST = 'ssh:dev-vm' as const

function makeMapping(
  overrides: Partial<RemotePathMapping> &
    Pick<RemotePathMapping, 'id' | 'hostPrefix' | 'localPrefix'>
): RemotePathMapping {
  return {
    hostId: WIN_HOST,
    openLocallyByDefault: false,
    ...overrides
  }
}

describe('resolveRemotePathMapping', () => {
  it('maps Windows host prefixes to macOS/POSIX local prefixes with mixed separators and case-insensitive matching', () => {
    const mappings: RemotePathMapping[] = [
      makeMapping({
        id: 'gdrive',
        hostId: WIN_HOST,
        hostPrefix: 'G:\\My Drive',
        localPrefix: '/Users/me/Library/CloudStorage/GoogleDrive-me@example.com/My Drive'
      })
    ]

    const resolvedBackslash = resolveRemotePathMapping({
      mappings,
      hostId: WIN_HOST,
      remotePath: 'G:\\My Drive\\project\\Report.docx'
    })
    expect(resolvedBackslash).toEqual({
      mapping: mappings[0],
      localPath:
        '/Users/me/Library/CloudStorage/GoogleDrive-me@example.com/My Drive/project/Report.docx',
      localPrefix: '/Users/me/Library/CloudStorage/GoogleDrive-me@example.com/My Drive',
      relativeSegments: ['project', 'Report.docx']
    })

    const resolvedMixedAndLowerDrive = resolveRemotePathMapping({
      mappings,
      hostId: WIN_HOST,
      remotePath: 'g:/my drive/Project\\Sub/Deck.pptx'
    })
    expect(resolvedMixedAndLowerDrive?.localPath).toBe(
      '/Users/me/Library/CloudStorage/GoogleDrive-me@example.com/My Drive/Project/Sub/Deck.pptx'
    )
    expect(resolvedMixedAndLowerDrive?.relativeSegments).toEqual(['Project', 'Sub', 'Deck.pptx'])
  })

  it('maps POSIX host prefixes to POSIX and Windows local prefixes', () => {
    const mappings: RemotePathMapping[] = [
      makeMapping({
        id: 'posix-to-posix',
        hostId: LINUX_HOST,
        hostPrefix: '/home/alice/Dropbox/',
        localPrefix: '/Users/me/Dropbox/'
      }),
      makeMapping({
        id: 'posix-to-win',
        hostId: SSH_HOST,
        hostPrefix: '/srv/shared',
        localPrefix: 'D:\\Synced\\Shared\\'
      })
    ]

    expect(
      resolveRemotePathMapping({
        mappings,
        hostId: LINUX_HOST,
        remotePath: '/home/alice/Dropbox/notes/todo.md'
      })?.localPath
    ).toBe('/Users/me/Dropbox/notes/todo.md')

    // POSIX host prefixes match case-sensitively.
    expect(
      resolveRemotePathMapping({
        mappings,
        hostId: LINUX_HOST,
        remotePath: '/home/alice/dropbox/notes/todo.md'
      })
    ).toBeNull()

    expect(
      resolveRemotePathMapping({
        mappings,
        hostId: SSH_HOST,
        remotePath: '/srv/shared/specs/v2/design.pdf'
      })?.localPath
    ).toBe('D:\\Synced\\Shared\\specs\\v2\\design.pdf')
  })

  it('preserves trailing whitespace on POSIX prefixes without silently collapsing paths', () => {
    const normalized = normalizeRemotePathMappings([
      {
        id: 'trailing-space',
        hostId: LINUX_HOST,
        hostPrefix: '/srv/synced ',
        localPrefix: '/home/me/synced '
      }
    ])

    expect(normalized).toEqual([
      {
        id: 'trailing-space',
        hostId: LINUX_HOST,
        hostPrefix: '/srv/synced ',
        localPrefix: '/home/me/synced '
      }
    ])
    expect(isValidRemotePathPrefix('/home/me/synced ')).toBe(true)

    expect(
      resolveRemotePathMapping({
        mappings: normalized,
        hostId: LINUX_HOST,
        remotePath: '/srv/synced /notes.md'
      })?.localPath
    ).toBe('/home/me/synced /notes.md')

    expect(
      resolveRemotePathMapping({
        mappings: normalized,
        hostId: LINUX_HOST,
        remotePath: '/srv/synced/notes.md'
      })
    ).toBeNull()
  })

  it('preserves distinct Unicode codepoints when matching POSIX prefixes', () => {
    const composedPrefix = '/srv/caf\u00e9'
    const decomposedPrefix = '/srv/cafe\u0301'
    const mappings: RemotePathMapping[] = [
      makeMapping({
        id: 'nfc',
        hostId: LINUX_HOST,
        hostPrefix: composedPrefix,
        localPrefix: '/Users/me/cafe-composed'
      }),
      makeMapping({
        id: 'nfd',
        hostId: LINUX_HOST,
        hostPrefix: decomposedPrefix,
        localPrefix: '/Users/me/cafe-decomposed'
      })
    ]

    const resolvedComposed = resolveRemotePathMapping({
      mappings,
      hostId: LINUX_HOST,
      remotePath: `${composedPrefix}/menu.md`
    })
    const resolvedDecomposed = resolveRemotePathMapping({
      mappings,
      hostId: LINUX_HOST,
      remotePath: `${decomposedPrefix}/menu.md`
    })

    expect(resolvedComposed?.mapping.id).toBe('nfc')
    expect(resolvedComposed?.localPath).toBe('/Users/me/cafe-composed/menu.md')
    expect(resolvedDecomposed?.mapping.id).toBe('nfd')
    expect(resolvedDecomposed?.localPath).toBe('/Users/me/cafe-decomposed/menu.md')
  })

  it('maps Windows UNC host prefixes cleanly', () => {
    const mappings: RemotePathMapping[] = [
      makeMapping({
        id: 'unc',
        hostId: WIN_HOST,
        hostPrefix: '\\\\fileserver\\TeamShare\\Projects',
        localPrefix: '/Volumes/TeamShare/Projects'
      })
    ]

    expect(
      resolveRemotePathMapping({
        mappings,
        hostId: WIN_HOST,
        remotePath: '//FILESERVER/teamshare/projects/2026/plan.xlsx'
      })?.localPath
    ).toBe('/Volumes/TeamShare/Projects/2026/plan.xlsx')
  })

  it('supports exact prefix matches and root prefixes', () => {
    const mappings: RemotePathMapping[] = [
      makeMapping({
        id: 'drive-root',
        hostId: WIN_HOST,
        hostPrefix: 'G:\\',
        localPrefix: '/Users/me/GDrive'
      }),
      makeMapping({
        id: 'folder',
        hostId: LINUX_HOST,
        hostPrefix: '/srv/docs',
        localPrefix: '/Users/me/Docs'
      })
    ]

    expect(
      resolveRemotePathMapping({
        mappings,
        hostId: WIN_HOST,
        remotePath: 'G:\\report.pdf'
      })?.localPath
    ).toBe('/Users/me/GDrive/report.pdf')

    expect(
      resolveRemotePathMapping({
        mappings,
        hostId: LINUX_HOST,
        remotePath: '/srv/docs'
      })?.localPath
    ).toBe('/Users/me/Docs')
  })

  it('prefers the longest matching prefix when nested prefixes exist', () => {
    const broad = makeMapping({
      id: 'broad',
      hostId: WIN_HOST,
      hostPrefix: 'G:\\',
      localPrefix: '/Users/me/DriveRoot'
    })
    const medium = makeMapping({
      id: 'medium',
      hostId: WIN_HOST,
      hostPrefix: 'G:\\My Drive',
      localPrefix: '/Users/me/MyDrive'
    })
    const specific = makeMapping({
      id: 'specific',
      hostId: WIN_HOST,
      hostPrefix: 'G:\\My Drive\\Client Projects',
      localPrefix: '/Users/me/ClientProjects',
      openLocallyByDefault: true
    })

    const mappings = [broad, specific, medium]

    const deep = resolveRemotePathMapping({
      mappings,
      hostId: WIN_HOST,
      remotePath: 'G:\\My Drive\\Client Projects\\acme\\spec.docx'
    })
    expect(deep?.mapping.id).toBe('specific')
    expect(deep?.localPath).toBe('/Users/me/ClientProjects/acme/spec.docx')
    expect(deep?.mapping.openLocallyByDefault).toBe(true)

    const mid = resolveRemotePathMapping({
      mappings,
      hostId: WIN_HOST,
      remotePath: 'G:\\My Drive\\budget.xlsx'
    })
    expect(mid?.mapping.id).toBe('medium')
    expect(mid?.localPath).toBe('/Users/me/MyDrive/budget.xlsx')
  })

  it('enforces strict path-segment boundaries', () => {
    const mappings: RemotePathMapping[] = [
      makeMapping({
        id: 'gdrive',
        hostId: WIN_HOST,
        hostPrefix: 'G:\\My Drive',
        localPrefix: '/Users/me/MyDrive'
      }),
      makeMapping({
        id: 'posix',
        hostId: LINUX_HOST,
        hostPrefix: '/srv/sync',
        localPrefix: '/Users/me/Sync'
      })
    ]

    expect(
      resolveRemotePathMapping({
        mappings,
        hostId: WIN_HOST,
        remotePath: 'G:\\My Drive 2\\report.docx'
      })
    ).toBeNull()

    expect(
      resolveRemotePathMapping({
        mappings,
        hostId: LINUX_HOST,
        remotePath: '/srv/sync-archive/report.docx'
      })
    ).toBeNull()
  })

  it('rejects path traversal, NUL bytes, embedded drive resets, and cross-platform separator smuggling', () => {
    const mappings: RemotePathMapping[] = [
      makeMapping({
        id: 'win',
        hostId: WIN_HOST,
        hostPrefix: 'G:\\My Drive',
        localPrefix: '/Users/me/MyDrive'
      }),
      makeMapping({
        id: 'posix-to-win',
        hostId: LINUX_HOST,
        hostPrefix: '/srv/sync',
        localPrefix: 'D:\\Sync'
      })
    ]

    const rejectedCases: {
      hostId: typeof WIN_HOST | typeof LINUX_HOST
      remotePath: string
    }[] = [
      { hostId: WIN_HOST, remotePath: 'G:\\My Drive\\..\\Secret\\keys.txt' },
      { hostId: WIN_HOST, remotePath: 'G:\\My Drive\\sub\\..\\..\\Secret\\keys.txt' },
      { hostId: WIN_HOST, remotePath: 'G:\\My Drive\\a\0b.docx' },
      { hostId: WIN_HOST, remotePath: 'G:\\My Drive\\C:\\Windows\\win.ini' },
      { hostId: WIN_HOST, remotePath: 'G:\\My Drive\\D:secret.txt' },
      { hostId: LINUX_HOST, remotePath: '/srv/sync/../etc/passwd' },
      { hostId: LINUX_HOST, remotePath: '/srv/sync/a/../../etc/passwd' },
      { hostId: LINUX_HOST, remotePath: '/srv/sync/file\0.txt' },
      { hostId: LINUX_HOST, remotePath: '/srv/sync/C:/Windows/win.ini' },
      // Backslash in POSIX relative path could become a path separator on a Windows client.
      { hostId: LINUX_HOST, remotePath: '/srv/sync/..\\..\\Windows\\System32\\calc.exe' }
    ]

    for (const testCase of rejectedCases) {
      expect(
        resolveRemotePathMapping({
          mappings,
          hostId: testCase.hostId,
          remotePath: testCase.remotePath
        }),
        testCase.remotePath
      ).toBeNull()
    }
  })

  it('enforces strict host-scope isolation and never triggers on other hosts or local host', () => {
    const mappings: RemotePathMapping[] = [
      makeMapping({
        id: 'host-a',
        hostId: 'runtime:host-a',
        hostPrefix: 'G:\\My Drive',
        localPrefix: '/Users/me/HostA'
      }),
      makeMapping({
        id: 'encoded',
        hostId: 'runtime:team%3Awin-box',
        hostPrefix: 'G:\\Shared',
        localPrefix: '/Users/me/Shared'
      })
    ]

    expect(
      resolveRemotePathMapping({
        mappings,
        hostId: 'runtime:host-b',
        remotePath: 'G:\\My Drive\\report.docx'
      })
    ).toBeNull()

    expect(
      resolveRemotePathMapping({
        mappings,
        hostId: 'ssh:host-a',
        remotePath: 'G:\\My Drive\\report.docx'
      })
    ).toBeNull()

    expect(
      resolveRemotePathMapping({
        mappings,
        hostId: 'local',
        remotePath: 'G:\\My Drive\\report.docx'
      })
    ).toBeNull()

    expect(
      resolveRemotePathMapping({
        mappings,
        hostId: 'runtime:unresolved-owner',
        remotePath: 'G:\\My Drive\\report.docx'
      })
    ).toBeNull()

    expect(
      resolveRemotePathMapping({
        mappings,
        hostId: null,
        remotePath: 'G:\\My Drive\\report.docx'
      })
    ).toBeNull()

    // Canonical host ID comparison matches equivalent encodings.
    expect(
      resolveRemotePathMapping({
        mappings,
        hostId: 'runtime:team:win-box',
        remotePath: 'G:\\Shared\\doc.pdf'
      })?.localPath
    ).toBe('/Users/me/Shared/doc.pdf')
  })
})

describe('remote path mapping validation and normalization', () => {
  it('validates host IDs and prefixes strictly', () => {
    expect(isValidRemotePathMappingHostId('runtime:win-box')).toBe(true)
    expect(isValidRemotePathMappingHostId('ssh:prod')).toBe(true)
    expect(isValidRemotePathMappingHostId('local')).toBe(false)
    expect(isValidRemotePathMappingHostId('runtime:unresolved-owner')).toBe(false)
    expect(isValidRemotePathMappingHostId('')).toBe(false)

    expect(isValidRemotePathPrefix('G:\\My Drive')).toBe(true)
    expect(isValidRemotePathPrefix('/Users/me/Drive')).toBe(true)
    expect(isValidRemotePathPrefix('\\\\fileserver\\share')).toBe(true)
    expect(isValidRemotePathPrefix('relative/path')).toBe(false)
    expect(isValidRemotePathPrefix('G:relative')).toBe(false)
    expect(isValidRemotePathPrefix('G:\\My Drive\\..\\Other')).toBe(false)
    expect(isValidRemotePathPrefix('/Users/me/../other')).toBe(false)
    expect(isValidRemotePathPrefix('\\\\?\\C:\\Windows')).toBe(false)
    expect(isValidRemotePathPrefix('/Users/me/bad\0path')).toBe(false)
  })

  it('normalizes persisted mappings, dropping malformed entries and deduplicating ids', () => {
    const normalized = normalizeRemotePathMappings([
      {
        id: 'm1',
        hostId: 'runtime:win:1',
        hostPrefix: 'G:\\My Drive\\',
        localPrefix: '/Users/me/Drive/',
        openLocallyByDefault: true
      },
      {
        id: 'm1',
        hostId: 'runtime:win:2',
        hostPrefix: 'D:\\Dup',
        localPrefix: '/Users/me/Dup'
      },
      {
        id: 'bad-local',
        hostId: 'local',
        hostPrefix: '/tmp/a',
        localPrefix: '/tmp/b'
      },
      {
        id: 'bad-traversal',
        hostId: 'runtime:win-1',
        hostPrefix: 'G:\\..\\etc',
        localPrefix: '/Users/me/Drive'
      }
    ])

    expect(normalized).toEqual([
      {
        id: 'm1',
        hostId: 'runtime:win%3A1',
        hostPrefix: 'G:\\My Drive',
        localPrefix: '/Users/me/Drive',
        openLocallyByDefault: true
      }
    ])
    expect(isValidRemotePathMapping(normalized?.[0])).toBe(true)
    expect(normalizeRemotePathMappings([])).toBeUndefined()
  })
})
