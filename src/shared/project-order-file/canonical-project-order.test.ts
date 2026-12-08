import { describe, expect, it } from 'vitest'
import type { Repo } from '../repository/repo-types'
import { buildSidebarProjectCatalog } from '../sidebar-list/catalog/sidebar-project-catalog'
import {
  applyCanonicalProjectOrder,
  applyRepoOrder,
  extractCanonicalProjectOrderKeys,
  getCanonicalProjectOrderKey,
  mergeCanonicalProjectOrder,
  normalizeCanonicalProjectOrderKey
} from './canonical-project-order'
import {
  formatProjectOrderDocument,
  parseProjectOrderDocument
} from './project-order-file-document'

function makeRepo(overrides: Partial<Repo> & Pick<Repo, 'id' | 'displayName'>): Repo {
  return {
    path: `/repos/${overrides.id}`,
    badgeColor: '#6b7280',
    addedAt: 1,
    ...overrides
  }
}

describe('canonical-project-order', () => {
  it('derives consistent canonical keys across OS paths, NFC/NFD Unicode, and Git providers while preserving non-GitHub path case', () => {
    const macLocal = makeRepo({
      id: 'mac-uuid-1',
      path: '/Users/alice/Repos/orca',
      displayName: 'orca',
      executionHostId: 'local',
      gitRemoteIdentity: {
        canonicalKey: 'github.com/stablyai/orca',
        remoteName: 'origin',
        remoteUrl: 'git@github.com:stablyai/orca.git'
      }
    })
    const windowsRemote = makeRepo({
      id: 'win-uuid-9',
      path: 'C:\\Users\\alice\\code\\orca',
      displayName: 'Orca-Custom-Name',
      executionHostId: 'runtime:env-home',
      upstream: { owner: 'StablyAI', repo: 'Orca' }
    })
    const gitlabUpper = makeRepo({
      id: 'gl-1',
      displayName: 'internal',
      gitRemoteIdentity: {
        canonicalKey: 'gitlab.company.com/Team/App',
        remoteName: 'origin',
        remoteUrl: 'https://gitlab.company.com/Team/App.git'
      }
    })
    const gitlabLower = makeRepo({
      id: 'gl-2',
      displayName: 'internal',
      gitRemoteIdentity: {
        canonicalKey: 'gitlab.company.com/Team/app',
        remoteName: 'origin',
        remoteUrl: 'https://gitlab.company.com/Team/app.git'
      }
    })
    const gitlabNfcUrl = makeRepo({
      id: 'gl-nfc',
      displayName: 'cafe',
      gitRemoteIdentity: {
        canonicalKey: 'gitlab.company.com/Team/Caf%C3%A9',
        remoteName: 'origin',
        remoteUrl: 'https://gitlab.company.com/Team/Caf%C3%A9.git'
      }
    })
    const gitlabNfdUrl = makeRepo({
      id: 'gl-nfd',
      displayName: 'cafe',
      gitRemoteIdentity: {
        canonicalKey: 'gitlab.company.com/Team/Cafe%CC%81',
        remoteName: 'origin',
        remoteUrl: 'https://gitlab.company.com/Team/Cafe%CC%81.git'
      }
    })
    const folderNfc = makeRepo({
      id: 'folder-nfc',
      displayName: '프로젝트'.normalize('NFC'),
      kind: 'folder',
      executionHostId: 'local'
    })
    const folderNfd = makeRepo({
      id: 'folder-nfd',
      displayName: '프로젝트'.normalize('NFD'),
      kind: 'folder',
      executionHostId: 'runtime:env-home'
    })

    expect(getCanonicalProjectOrderKey(macLocal)).toBe('github:stablyai/orca')
    expect(getCanonicalProjectOrderKey(windowsRemote)).toBe('github:stablyai/orca')
    expect(getCanonicalProjectOrderKey(gitlabUpper)).toBe('git:gitlab.company.com/Team/App')
    expect(getCanonicalProjectOrderKey(gitlabLower)).toBe('git:gitlab.company.com/Team/app')
    expect(getCanonicalProjectOrderKey(gitlabUpper)).not.toBe(
      getCanonicalProjectOrderKey(gitlabLower)
    )
    expect(getCanonicalProjectOrderKey(gitlabNfcUrl)).toBe('git:gitlab.company.com/Team/Café')
    expect(getCanonicalProjectOrderKey(gitlabNfdUrl)).toBe('git:gitlab.company.com/Team/Café')
    expect(getCanonicalProjectOrderKey(folderNfc)).toBe(getCanonicalProjectOrderKey(folderNfd))
    const nbspKey = getCanonicalProjectOrderKey(
      makeRepo({
        id: 'gl-nbsp',
        displayName: 'app',
        gitRemoteIdentity: {
          canonicalKey: 'gitlab.company.com/Team/App%C2%A0',
          remoteName: 'origin',
          remoteUrl: 'https://gitlab.company.com/Team/App%C2%A0.git'
        }
      })
    )
    expect(nbspKey).toBe('git:gitlab.company.com/Team/App%C2%A0')
    expect(
      mergeCanonicalProjectOrder([getCanonicalProjectOrderKey(gitlabUpper)], [nbspKey])
    ).toEqual(['git:gitlab.company.com/Team/App', 'git:gitlab.company.com/Team/App%C2%A0'])
  })

  it('orders mixed local and remote repos by canonical order, preserves array identity when unchanged, and keeps unranked repos behind in manual order', () => {
    const repoA = makeRepo({
      id: 'a',
      displayName: 'alpha',
      executionHostId: 'local',
      upstream: { owner: 'org', repo: 'alpha' }
    })
    const repoB = makeRepo({
      id: 'b',
      displayName: 'beta',
      executionHostId: 'runtime:home',
      upstream: { owner: 'org', repo: 'beta' }
    })
    const repoC = makeRepo({
      id: 'c',
      displayName: 'gamma',
      kind: 'folder',
      executionHostId: 'runtime:home'
    })
    const unranked1 = makeRepo({
      id: 'u1',
      displayName: 'unranked-one',
      executionHostId: 'local',
      gitRemoteIdentity: null
    })
    const unranked2 = makeRepo({
      id: 'u2',
      displayName: 'unranked-two',
      executionHostId: 'runtime:home',
      gitRemoteIdentity: null
    })

    const repos = [unranked1, repoA, unranked2, repoB, repoC]
    const manualOrder = [
      { hostId: 'runtime:home' as const, repoId: 'u2' },
      { hostId: 'local' as const, repoId: 'u1' }
    ]
    const canonicalOrder = [
      'folder:gamma',
      'github:org/beta',
      'github:org/missing',
      'github:org/alpha'
    ]

    const result = applyRepoOrder(repos, manualOrder, canonicalOrder)
    expect(result.map((r) => r.id)).toEqual(['c', 'b', 'a', 'u2', 'u1'])

    expect(applyCanonicalProjectOrder(result, canonicalOrder)).toBe(result)
    expect(applyCanonicalProjectOrder(repos, [])).toBe(repos)

    // When manual order and canonical order cancel out back to the input order, keep original reference.
    const alreadyCanonical = [repoB, repoA]
    expect(
      applyRepoOrder(
        alreadyCanonical,
        [
          { hostId: 'local', repoId: 'a' },
          { hostId: 'runtime:home', repoId: 'b' }
        ],
        ['github:org/beta', 'github:org/alpha']
      )
    ).toBe(alreadyCanonical)
  })

  it('skips Git repos whose remote identity is still pending when extracting keys for file persistence', () => {
    const resolved = makeRepo({
      id: 'r1',
      displayName: 'orca',
      upstream: { owner: 'stablyai', repo: 'orca' }
    })
    const pendingGit = makeRepo({
      id: 'r2',
      displayName: 'not-probed-yet',
      kind: 'git'
    })
    const remoteLessGit = makeRepo({
      id: 'r3',
      displayName: 'local-only',
      kind: 'git',
      gitRemoteIdentity: null
    })
    const folder = makeRepo({ id: 'f1', displayName: 'notes', kind: 'folder' })

    expect(extractCanonicalProjectOrderKeys([resolved, pendingGit, remoteLessGit, folder])).toEqual(
      ['github:stablyai/orca', 'local:local-only', 'folder:notes']
    )
  })

  it('applies canonical project order across merged own + paired server catalogs for mobile/headless', () => {
    const ownRepo = makeRepo({
      id: 'own-1',
      displayName: 'alpha',
      executionHostId: 'local',
      upstream: { owner: 'org', repo: 'alpha' }
    })
    const remoteRepo = makeRepo({
      id: 'remote-1',
      displayName: 'beta',
      executionHostId: 'runtime:server-a',
      upstream: { owner: 'org', repo: 'beta' }
    })

    const catalog = buildSidebarProjectCatalog(
      { repos: [ownRepo], projectGroups: [], projects: [], setups: [] },
      [
        {
          hostId: 'runtime:server-a',
          repos: [remoteRepo],
          projectGroups: [],
          projection: { projects: [], setups: [] }
        }
      ],
      { manualRepoOrder: [{ hostId: 'local', repoId: 'own-1' }], projectOrderBy: 'manual' },
      ['github:org/beta', 'github:org/alpha']
    )

    expect(catalog.repos.map((r) => r.id)).toEqual(['remote-1', 'own-1'])
  })

  it('satisfies partial-order merge invariants across subsets, hidden rows, reordering, and new entries', () => {
    const cases: { existing: string[]; visible: string[]; expected: string[] }[] = [
      {
        existing: ['a', 'b', 'c', 'd', 'e', 'f'],
        visible: ['a', 'f', 'c', 'd'],
        expected: ['a', 'b', 'f', 'c', 'e', 'd']
      },
      {
        existing: ['a', 'h', 'b'],
        visible: ['b', 'a'],
        expected: ['b', 'h', 'a']
      },
      {
        existing: ['a', 'b', 'c'],
        visible: ['a', 'g', 'c'],
        expected: ['a', 'g', 'b', 'c']
      },
      {
        existing: ['a', 'b', 'c'],
        visible: ['g1', 'g2', 'a', 'c'],
        expected: ['g1', 'g2', 'a', 'b', 'c']
      },
      {
        existing: ['a', 'b'],
        visible: ['x', 'y'],
        expected: ['a', 'b', 'x', 'y']
      },
      {
        existing: ['a', 'b', 'c', 'd'],
        visible: ['c', 'g1', 'g2', 'a'],
        expected: ['c', 'g1', 'g2', 'b', 'a', 'd']
      }
    ]

    for (const { existing, visible, expected } of cases) {
      const merged = mergeCanonicalProjectOrder(existing, visible)
      expect(merged).toEqual(expected)
      expect(new Set(merged).size).toBe(merged.length)
      for (const entry of existing) {
        expect(merged).toContain(entry)
      }
      const visibleSet = new Set(visible)
      expect(merged.filter((k) => visibleSet.has(k))).toEqual(visible)
      expect(merged.filter((k) => !visibleSet.has(k))).toEqual(
        existing.filter((k) => !visibleSet.has(k))
      )
    }
  })

  it('round-trips project-order.json preserving BOM, indentation, CRLF, and unknown keys including __proto__', () => {
    const raw =
      '\uFEFF{\r\n    "version": 1,\r\n    "projects": [\r\n        "github:StablyAI/Orca"\r\n    ],\r\n    "customNote": "keep-me",\r\n    "__proto__": {"keep": true}\r\n}\r\n'
    const parsed = parseProjectOrderDocument(raw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) {
      return
    }
    expect(parsed.document.projects).toEqual(['github:stablyai/orca'])
    const formatted = formatProjectOrderDocument(
      ['github:stablyai/orca', 'folder:office-manager'],
      parsed.document
    )
    expect(formatted.startsWith('\uFEFF')).toBe(true)
    expect(formatted.includes('\r\n    "customNote": "keep-me"')).toBe(true)
    expect(formatted.includes('\r\n    "__proto__": {')).toBe(true)
    expect(formatted.endsWith('\r\n')).toBe(true)

    const reparsed = parseProjectOrderDocument(formatted)
    expect(reparsed.ok).toBe(true)
    if (reparsed.ok) {
      expect(reparsed.document.projects).toEqual(['github:stablyai/orca', 'folder:office-manager'])
      expect(Object.entries(reparsed.document.extraFields)).toEqual([
        ['customNote', 'keep-me'],
        ['__proto__', { keep: true }]
      ])
    }
  })

  it('rejects invalid JSON, non-array projects, malformed entries, and over-limit files without silent truncation', () => {
    expect(parseProjectOrderDocument('{not json').ok).toBe(false)
    expect(parseProjectOrderDocument('["a", "b"]').ok).toBe(false)
    expect(parseProjectOrderDocument('{"version":1,"projects":"oops"}').ok).toBe(false)
    expect(parseProjectOrderDocument('{"version":1,"projects":[42,"folder:alpha"]}').ok).toBe(false)
    const overLimit = JSON.stringify({
      version: 1,
      projects: Array.from({ length: 10_001 }, (_, i) => `github:org/repo-${i}`)
    })
    expect(parseProjectOrderDocument(overLimit).ok).toBe(false)

    // Literal whitespace (SSH) and %20 (HTTPS) must normalize identically, and length limits apply after normalization.
    expect(normalizeCanonicalProjectOrderKey('git:git.example.com/Team/My App')).toBe(
      normalizeCanonicalProjectOrderKey('git:git.example.com/Team/My%20App')
    )
    const longEncoded = normalizeCanonicalProjectOrderKey(
      `git:git.example.com/team/${'%C3%A9'.repeat(100)}`
    )
    expect(longEncoded).not.toBeNull()
    expect(normalizeCanonicalProjectOrderKey(longEncoded)).toBe(longEncoded)
    expect(normalizeCanonicalProjectOrderKey(`folder:${'İ'.repeat(253)}`)).toBeNull()
  })
})
