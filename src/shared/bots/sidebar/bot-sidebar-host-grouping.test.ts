import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../execution-host/execution-host'
import {
  BOT_SHARED_HOST_SECTION_ID,
  arrangeBotHostSections,
  buildBotHostFilterPills,
  deriveBotSidebarHostTabs,
  getBotHostGroupKey,
  resolveBotSidebarHostPresentation,
  resolveCanonicalBotHostId,
  resolveEffectiveBotVisibleHostIds,
  selectBotHostFilterPill,
  spliceBotHostBucketOrder,
  type BotSidebarHostItem
} from './bot-sidebar-host-grouping'

type TestEntry =
  | { kind: 'bot'; id: string; bot: { hostId: ExecutionHostId; name: string } }
  | { kind: 'group'; id: string; group: { hostId: ExecutionHostId; name: string } }

type TestFolder = { kind: 'folder'; id: string }

function botEntry(id: string, hostId: ExecutionHostId, name = id): TestEntry {
  return { kind: 'bot', id: `${hostId}/${id}`, bot: { hostId, name } }
}

function groupEntry(id: string, hostId: ExecutionHostId, name = id): TestEntry {
  return { kind: 'group', id: `${hostId}/${id}`, group: { hostId, name } }
}

function host(
  id: ExecutionHostId,
  label: string,
  extra: Partial<BotSidebarHostItem> = {}
): BotSidebarHostItem {
  return {
    id,
    label,
    kind: id === 'local' ? 'local' : id.startsWith('ssh:') ? 'ssh' : 'runtime',
    isDefaultLocalLabel: id === 'local',
    ...extra
  }
}

describe('bot-sidebar-host-grouping', () => {
  it('orders Local first, preserves remote host order, and synthesizes fallback entries for offline unlisted hosts', () => {
    const hosts: BotSidebarHostItem[] = [
      host('runtime:linux', 'Linux Box'),
      host('local', 'Local Mac'),
      host('runtime:m4', 'Work Mac', { aliasHostIds: ['ssh:m4'] }),
      host('ssh:m4', 'Work Mac', { mergedIntoHostId: 'runtime:m4' }),
      host('runtime:empty', 'Unused Server')
    ]
    const entries: TestEntry[] = [
      botEntry('a', 'runtime:linux'),
      botEntry('b', 'ssh:m4'),
      botEntry('c', 'local'),
      botEntry('d', 'runtime:offline-box'),
      botEntry('s', 'runtime:shared-alice')
    ]

    const tabs = deriveBotSidebarHostTabs({
      hosts,
      entries,
      isShared: (id) => id === 'runtime:shared-alice',
      fallbackLabelOf: (id) => (id === 'runtime:offline-box' ? 'Offline Box' : id)
    })

    expect(tabs.map((item) => [item.id, item.label])).toEqual([
      ['local', 'Local Mac'],
      ['runtime:linux', 'Linux Box'],
      ['runtime:m4', 'Work Mac'],
      ['runtime:offline-box', 'Offline Box']
    ])
    expect(resolveCanonicalBotHostId('ssh:m4', hosts)).toBe('runtime:m4')
  })

  it('keeps zero clutter for local-only setups and hides quick filter, grouping, and badges', () => {
    const localOnly = [host('local', 'Local Mac')]
    const pills = buildBotHostFilterPills(localOnly, null)
    const presentation = resolveBotSidebarHostPresentation({
      availableHosts: localOnly,
      effectiveVisibleHostIds: null,
      sortBy: 'manual',
      isSearching: false
    })

    expect(pills.showBar).toBe(false)
    expect(presentation).toEqual({
      hasMultipleHosts: false,
      showQuickHostFilter: false,
      multiHostView: false,
      groupByHost: false,
      showFlatRowHostBadge: false,
      suppressRedundantHostBadge: false
    })
  })

  it('falls back to All hosts when a previously selected remote host disappears after lists finish loading', () => {
    const remaining = [host('local', 'Local Mac')]

    // While startup is still loading remote bots, keep the persisted selection intact.
    expect(
      resolveEffectiveBotVisibleHostIds(['runtime:removed'], remaining, { listsRead: false })
    ).toEqual(['runtime:removed'])

    // Once lists have read and the selected host is gone, fall back cleanly to All hosts (null).
    expect(
      resolveEffectiveBotVisibleHostIds(['runtime:removed'], remaining, { listsRead: true })
    ).toBeNull()

    // If only Local remains and the filter named Local, normalize back to null so local-only stays uncluttered.
    expect(resolveEffectiveBotVisibleHostIds(['local'], remaining, { listsRead: true })).toBeNull()

    // When two hosts remain and one valid host is selected, keep that selection.
    const twoHosts = [host('local', 'Local Mac'), host('runtime:m4', 'Work Mac')]
    expect(
      resolveEffectiveBotVisibleHostIds(['runtime:m4'], twoHosts, { listsRead: true })
    ).toEqual(['runtime:m4'])
  })

  it('expands merged alias host IDs when selecting a quick host filter pill and synchronizes active states', () => {
    const allHosts = [
      host('local', 'Local Mac'),
      host('runtime:m4', 'Work Mac', { aliasHostIds: ['ssh:m4'] }),
      host('ssh:m4', 'Work Mac', { mergedIntoHostId: 'runtime:m4' }),
      host('runtime:linux', 'Linux')
    ]
    const available = [allHosts[0]!, allHosts[1]!, allHosts[3]!]

    const selectedM4 = selectBotHostFilterPill(available, allHosts, 'runtime:m4')
    expect(selectedM4).toEqual(['runtime:m4', 'ssh:m4'])
    expect(selectBotHostFilterPill(available, allHosts, null)).toBeNull()

    const singleState = buildBotHostFilterPills(available, selectedM4)
    expect(singleState.showBar).toBe(true)
    expect(singleState.allActive).toBe(false)
    expect(singleState.pills.map((pill) => [pill.id, pill.active])).toEqual([
      ['local', false],
      ['runtime:m4', true],
      ['runtime:linux', false]
    ])

    // Multi-host checkbox selection from the options menu lights each checked pill and unlights All.
    const multiState = buildBotHostFilterPills(available, ['local', 'runtime:m4'])
    expect(multiState.allActive).toBe(false)
    expect(multiState.pills.map((pill) => [pill.id, pill.active])).toEqual([
      ['local', true],
      ['runtime:m4', true],
      ['runtime:linux', false]
    ])

    // Selecting every available host marks All active.
    const allCheckedState = buildBotHostFilterPills(available, [
      'local',
      'runtime:m4',
      'runtime:linux'
    ])
    expect(allCheckedState.allActive).toBe(true)
    expect(allCheckedState.pills.every((pill) => !pill.active)).toBe(true)
  })

  it('switches cleanly between grouped sections and flat+badge modes across sort, filter, and search views', () => {
    const twoHosts = [host('local', 'Local Mac'), host('runtime:m4', 'Work Mac')]

    // Manual & Name in All hosts -> collapsible host sections, no redundant row badges inside sections.
    expect(
      resolveBotSidebarHostPresentation({
        availableHosts: twoHosts,
        effectiveVisibleHostIds: null,
        sortBy: 'manual',
        isSearching: false
      })
    ).toEqual({
      hasMultipleHosts: true,
      showQuickHostFilter: true,
      multiHostView: true,
      groupByHost: true,
      showFlatRowHostBadge: false,
      suppressRedundantHostBadge: true
    })

    expect(
      resolveBotSidebarHostPresentation({
        availableHosts: twoHosts,
        effectiveVisibleHostIds: null,
        sortBy: 'name',
        isSearching: false
      }).groupByHost
    ).toBe(true)

    // Agent Activity (smart) & Recent in All hosts -> flat priority/recency list + subtle host badge.
    for (const sortBy of ['smart', 'recent'] as const) {
      expect(
        resolveBotSidebarHostPresentation({
          availableHosts: twoHosts,
          effectiveVisibleHostIds: null,
          sortBy,
          isSearching: false
        })
      ).toEqual({
        hasMultipleHosts: true,
        showQuickHostFilter: true,
        multiHostView: true,
        groupByHost: false,
        showFlatRowHostBadge: true,
        suppressRedundantHostBadge: false
      })
    }

    // Active search in All hosts -> flat results + subtle host badge.
    expect(
      resolveBotSidebarHostPresentation({
        availableHosts: twoHosts,
        effectiveVisibleHostIds: null,
        sortBy: 'manual',
        isSearching: true
      })
    ).toEqual({
      hasMultipleHosts: true,
      showQuickHostFilter: true,
      multiHostView: true,
      groupByHost: false,
      showFlatRowHostBadge: true,
      suppressRedundantHostBadge: false
    })

    // Single-host filtered view -> keep quick host filter bar, flat rows, suppress redundant host badges.
    expect(
      resolveBotSidebarHostPresentation({
        availableHosts: twoHosts,
        effectiveVisibleHostIds: ['runtime:m4'],
        sortBy: 'manual',
        isSearching: false
      })
    ).toEqual({
      hasMultipleHosts: true,
      showQuickHostFilter: true,
      multiHostView: false,
      groupByHost: false,
      showFlatRowHostBadge: false,
      suppressRedundantHostBadge: true
    })
  })

  it('isolates distinct host IDs that share the same display name and keeps collapse state per canonical ID', () => {
    const hosts = [
      host('local', 'Local Mac'),
      host('runtime:studio-a', 'Mac Studio', { detail: '10.0.0.1' }),
      host('runtime:studio-b', 'Mac Studio', { detail: '10.0.0.2' })
    ]
    const pills = buildBotHostFilterPills(hosts, null)
    expect(pills.pills.map((pill) => [pill.id, pill.duplicateLabel])).toEqual([
      ['local', false],
      ['runtime:studio-a', true],
      ['runtime:studio-b', true]
    ])

    const a = botEntry('a', 'runtime:studio-a', 'Alpha')
    const b = botEntry('b', 'runtime:studio-b', 'Beta')
    const local = botEntry('l', 'local', 'Local Bot')
    const collapsedKey = getBotHostGroupKey('runtime:studio-a')
    expect(collapsedKey).toBe('bot-host:runtime:studio-a')

    const result = arrangeBotHostSections<TestEntry, TestFolder>({
      rows: [b, a, local],
      topCount: 0,
      folderOf: () => undefined,
      hosts,
      collapsedGroups: new Set([collapsedKey])
    })

    // Local first, then studio-a (collapsed), then studio-b (expanded).
    expect(result.rows.map((row) => row.id)).toEqual([
      'bot-host:local',
      'local/l',
      'bot-host:runtime:studio-a',
      'bot-host:runtime:studio-b',
      'runtime:studio-b/b'
    ])
    // Visible entries omit collapsed studio-a bots, while hostSectionById still maps them for reveal/unfold.
    expect(result.visible.map((entry) => entry.id)).toEqual(['local/l', 'runtime:studio-b/b'])
    expect(result.hostSectionById.get('runtime:studio-a/a')).toBe('bot-host:runtime:studio-a')
    expect(result.hostSectionById.get('runtime:studio-b/b')).toBe('bot-host:runtime:studio-b')
  })

  it('keeps pinned rows and user folders intact while grouping loose rows by canonical host and shared agents last', () => {
    const hosts = [
      host('local', 'Local Mac'),
      host('runtime:m4', 'Work Mac', { aliasHostIds: ['ssh:m4'] }),
      host('ssh:m4', 'Work Mac', { mergedIntoHostId: 'runtime:m4' })
    ]
    const pinnedBot = botEntry('pin', 'runtime:m4')
    const folderRow: TestFolder = { kind: 'folder', id: 'folder:ops' }
    const folderMember = botEntry('in-folder', 'local')
    const looseRemote = botEntry('r1', 'runtime:m4')
    const looseAliasGroup = groupEntry('g1', 'ssh:m4')
    const looseLocal = botEntry('l1', 'local')
    const sharedBot = botEntry('sh1', 'runtime:shared-bob')

    const result = arrangeBotHostSections<TestEntry, TestFolder>({
      rows: [
        pinnedBot,
        folderRow,
        folderMember,
        looseRemote,
        looseAliasGroup,
        looseLocal,
        sharedBot
      ],
      topCount: 1,
      folderOf: (id) => (id === folderMember.id ? 'ops' : undefined),
      hosts,
      collapsedGroups: new Set(),
      isShared: (id) => id === 'runtime:shared-bob',
      sharedSectionLabel: 'Shared'
    })

    expect(result.rows.map((row) => row.id)).toEqual([
      'runtime:m4/pin',
      'folder:ops',
      'local/in-folder',
      'bot-host:local',
      'local/l1',
      'bot-host:runtime:m4',
      'runtime:m4/r1',
      'ssh:m4/g1',
      `bot-host:${BOT_SHARED_HOST_SECTION_ID}`,
      'runtime:shared-bob/sh1'
    ])
    expect(result.hostBucketById.get('runtime:m4/pin')).toBeUndefined()
    expect(result.hostBucketById.get('local/in-folder')).toBeUndefined()
    expect(result.hostBucketById.get('runtime:m4/r1')).toBe('bot-host:runtime:m4')
    expect(result.hostBucketById.get('ssh:m4/g1')).toBe('bot-host:runtime:m4')
    expect(result.hostBucketIndexById.get('runtime:m4/r1')).toBe(0)
    expect(result.hostBucketIndexById.get('ssh:m4/g1')).toBe(1)
  })

  it('splices a reordered host bucket into the full sectioned order including collapsed host sections', () => {
    const hosts = [
      host('local', 'Local Mac'),
      host('runtime:m4', 'Work Mac'),
      host('runtime:linux', 'Linux Box')
    ]
    // Entries arrive in Name sort order across all three hosts; Linux is collapsed.
    const alpha = botEntry('alpha', 'local', 'Alpha')
    const beta = botEntry('beta', 'local', 'Beta')
    const gamma = botEntry('gamma', 'local', 'Gamma')
    const aardvark = botEntry('aardvark', 'runtime:m4', 'Aardvark')
    const zebra = botEntry('zebra', 'runtime:m4', 'Zebra')
    const builder = botEntry('builder', 'runtime:linux', 'Builder')
    const deploy = botEntry('deploy', 'runtime:linux', 'Deploy')

    const arranged = arrangeBotHostSections<TestEntry, TestFolder>({
      rows: [aardvark, alpha, beta, builder, deploy, gamma, zebra],
      topCount: 0,
      folderOf: () => undefined,
      hosts,
      collapsedGroups: new Set([getBotHostGroupKey('runtime:linux')])
    })

    // Visible omits collapsed Linux members, while sectionedIds preserves every section in order.
    expect(arranged.visible.map((entry) => entry.id)).toEqual([
      'local/alpha',
      'local/beta',
      'local/gamma',
      'runtime:m4/aardvark',
      'runtime:m4/zebra'
    ])
    expect(arranged.sectionedIds).toEqual([
      'local/alpha',
      'local/beta',
      'local/gamma',
      'runtime:m4/aardvark',
      'runtime:m4/zebra',
      'runtime:linux/builder',
      'runtime:linux/deploy'
    ])

    // Drag Gamma to the top of Local while in Name sort: Work Mac and collapsed Linux stay in Name order.
    const spliced = spliceBotHostBucketOrder({
      bucketOrder: ['local/gamma', 'local/alpha', 'local/beta'],
      fullSectionedOrder: arranged.sectionedIds,
      bucketKey: getBotHostGroupKey('local'),
      hostSectionById: arranged.hostSectionById
    })

    expect(spliced).toEqual([
      'local/gamma',
      'local/alpha',
      'local/beta',
      'runtime:m4/aardvark',
      'runtime:m4/zebra',
      'runtime:linux/builder',
      'runtime:linux/deploy'
    ])
  })
})
