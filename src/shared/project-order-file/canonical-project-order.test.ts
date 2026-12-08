import { describe, expect, it } from 'vitest'
import type { Repo } from '../repository/repo-types'
import {
  applyCanonicalProjectOrder,
  applyRepoOrder,
  extractCanonicalProjectOrderKeys,
  getCanonicalProjectOrderKey,
  mergeCanonicalProjectOrder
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
  it('derives the same canonical key for identical repos across local, remote, and OS paths', () => {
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
    const gitlabRepo = makeRepo({
      id: 'gl-1',
      displayName: 'internal',
      gitRemoteIdentity: {
        canonicalKey: 'gitlab.company.com/Team/App',
        remoteName: 'origin',
        remoteUrl: 'https://gitlab.company.com/Team/App.git'
      }
    })
    const folderA = makeRepo({
      id: 'folder-a',
      displayName: 'Office-Manager',
      kind: 'folder',
      executionHostId: 'local'
    })
    const folderB = makeRepo({
      id: 'folder-b',
      displayName: ' office-manager ',
      kind: 'folder',
      executionHostId: 'runtime:env-home'
    })

    expect(getCanonicalProjectOrderKey(macLocal)).toBe('github:stablyai/orca')
    expect(getCanonicalProjectOrderKey(windowsRemote)).toBe('github:stablyai/orca')
    expect(getCanonicalProjectOrderKey(gitlabRepo)).toBe('git:gitlab.company.com/team/app')
    expect(getCanonicalProjectOrderKey(folderA)).toBe('folder:office-manager')
    expect(getCanonicalProjectOrderKey(folderB)).toBe('folder:office-manager')
  })

  it('orders mixed local and remote repos by canonical order while keeping unranked repos behind in manual order', () => {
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
      executionHostId: 'local'
    })
    const unranked2 = makeRepo({
      id: 'u2',
      displayName: 'unranked-two',
      executionHostId: 'runtime:home'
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

    // Preserves array identity when already ordered or canonical order is empty.
    expect(applyCanonicalProjectOrder(result, canonicalOrder)).toBe(result)
    expect(applyCanonicalProjectOrder(repos, [])).toBe(repos)
  })

  it('extracts deduplicated canonical keys when the same repo exists on multiple hosts', () => {
    const localCopy = makeRepo({
      id: 'r1',
      displayName: 'orca',
      executionHostId: 'local',
      upstream: { owner: 'stablyai', repo: 'orca' }
    })
    const remoteCopy = makeRepo({
      id: 'r2',
      displayName: 'orca',
      executionHostId: 'runtime:home',
      upstream: { owner: 'stablyai', repo: 'orca' }
    })
    const folder = makeRepo({ id: 'f1', displayName: 'notes', kind: 'folder' })

    expect(extractCanonicalProjectOrderKeys([localCopy, folder, remoteCopy])).toEqual([
      'github:stablyai/orca',
      'folder:notes'
    ])
  })

  it('satisfies partial-order merge invariants across partial subsets, reordering, and new entries', () => {
    const cases: { existing: string[]; visible: string[]; expected: string[] }[] = [
      // Reorder subset while preserving unseen entries in place.
      {
        existing: ['a', 'b', 'c', 'd', 'e', 'f'],
        visible: ['a', 'f', 'c', 'd'],
        expected: ['a', 'b', 'f', 'c', 'e', 'd']
      },
      // Insert new item in the middle relative to visible neighbors.
      {
        existing: ['a', 'b', 'c'],
        visible: ['a', 'g', 'c'],
        expected: ['a', 'g', 'b', 'c']
      },
      // Insert consecutive new items at the start.
      {
        existing: ['a', 'b', 'c'],
        visible: ['g1', 'g2', 'a', 'c'],
        expected: ['g1', 'g2', 'a', 'b', 'c']
      },
      // Disjoint sets preserve existing first, then append visible in order.
      {
        existing: ['a', 'b'],
        visible: ['x', 'y'],
        expected: ['a', 'b', 'x', 'y']
      },
      // Reordering and inserting simultaneously.
      {
        existing: ['a', 'b', 'c', 'd'],
        visible: ['c', 'g1', 'g2', 'a'],
        expected: ['c', 'g1', 'g2', 'b', 'a', 'd']
      }
    ]

    for (const { existing, visible, expected } of cases) {
      const merged = mergeCanonicalProjectOrder(existing, visible)
      expect(merged).toEqual(expected)

      // Invariant 1: no duplicates.
      expect(new Set(merged).size).toBe(merged.length)
      // Invariant 2: every existing entry is preserved.
      for (const entry of existing) {
        expect(merged).toContain(entry)
      }
      // Invariant 3: visible subsequence matches the user's exact drag order.
      const visibleSet = new Set(visible)
      expect(merged.filter((k) => visibleSet.has(k))).toEqual(visible)
      // Invariant 4: unseen entries keep their exact relative order.
      const unseenOriginal = existing.filter((k) => !visibleSet.has(k))
      expect(merged.filter((k) => !visibleSet.has(k))).toEqual(unseenOriginal)
    }
  })

  it('round-trips project-order.json preserving BOM, indentation, CRLF, and unknown keys', () => {
    const raw =
      '\uFEFF{\r\n    "version": 1,\r\n    "projects": [\r\n        "github:StablyAI/Orca"\r\n    ],\r\n    "customNote": "keep-me"\r\n}\r\n'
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
    expect(formatted.endsWith('\r\n')).toBe(true)

    const reparsed = parseProjectOrderDocument(formatted)
    expect(reparsed.ok).toBe(true)
    if (reparsed.ok) {
      expect(reparsed.document.projects).toEqual(['github:stablyai/orca', 'folder:office-manager'])
      expect(reparsed.document.extraFields).toEqual({ customNote: 'keep-me' })
    }
  })

  it('rejects invalid JSON or non-array projects fields without guessing', () => {
    expect(parseProjectOrderDocument('{not json').ok).toBe(false)
    expect(parseProjectOrderDocument('["a", "b"]').ok).toBe(false)
    expect(parseProjectOrderDocument('{"version":1,"projects":"oops"}').ok).toBe(false)
    const empty = parseProjectOrderDocument('')
    expect(empty.ok).toBe(true)
    if (empty.ok) {
      expect(empty.document.projects).toEqual([])
    }
  })
})
