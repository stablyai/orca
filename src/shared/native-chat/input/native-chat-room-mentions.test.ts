import { describe, expect, it } from 'vitest'
import { rankNativeChatRoomMembers, type RankableMember } from './native-chat-room-mentions'
import {
  CLOSED_MENTION_RECENCY_SNAPSHOT,
  MAX_NATIVE_CHAT_MENTION_RECENCY_ENTRIES,
  buildNativeChatMentionRecencySnapshot,
  mergeNativeChatMentionRecencyMaps,
  parseNativeChatMentionRecency,
  recordNativeChatMentionRecencyEntry,
  resolveNativeChatMentionRecency,
  serializeNativeChatMentionRecency,
  transitionNativeChatMentionRecencySnapshot,
  type NativeChatMentionRecencyMap
} from './native-chat-mention-recency'

const MINUTE = 60_000
const NOW = 1_700_000_000_000

const MEMBERS: RankableMember[] = [
  { name: 'Alpha', key: 'local\0alpha', recentKey: 'local\0alpha' },
  { name: 'Beta', key: 'local\0beta', recentKey: 'local\0beta' },
  { name: 'Current', key: 'local\0current', recentKey: 'local\0current', own: true },
  { name: 'Gamma', key: 'local\0gamma', recentKey: 'local\0gamma' },
  { name: 'Paused', key: 'local\0paused', recentKey: 'local\0paused', unavailable: 'Paused' }
]

describe('native-chat mention recency & room ranking', () => {
  it('ranks Recent by direct user chat even when a bot was never @-mentioned', () => {
    let map: NativeChatMentionRecencyMap = {}
    map = recordNativeChatMentionRecencyEntry(map, 'local\0alpha', 'mentioned', NOW - 10 * MINUTE)
    map = recordNativeChatMentionRecencyEntry(map, 'local\0beta', 'chatted', NOW - 1 * MINUTE)

    const snapshot = buildNativeChatMentionRecencySnapshot(map, NOW)
    const ranked = rankNativeChatRoomMembers(MEMBERS, '', snapshot.recent)

    expect(ranked.recentCount).toBe(2)
    expect(ranked.matches.slice(0, 2).map((match) => match.value)).toEqual([
      'local\0beta',
      'local\0alpha'
    ])
    expect(snapshot.reasons.get('local\0beta')).toEqual({
      kind: 'chatted',
      at: NOW - 1 * MINUTE
    })
    expect(snapshot.reasons.get('local\0alpha')).toEqual({
      kind: 'mentioned',
      at: NOW - 10 * MINUTE
    })
  })

  it('orders Recent by the later of last user chat or last @ mention and picks the winning reason', () => {
    let map: NativeChatMentionRecencyMap = {}
    // Alpha: chatted 10m ago, then mentioned 2m ago -> mentioned wins and beats Beta (chatted 5m ago).
    map = recordNativeChatMentionRecencyEntry(map, 'local\0alpha', 'chatted', NOW - 10 * MINUTE)
    map = recordNativeChatMentionRecencyEntry(map, 'local\0alpha', 'mentioned', NOW - 2 * MINUTE)
    map = recordNativeChatMentionRecencyEntry(map, 'local\0beta', 'chatted', NOW - 5 * MINUTE)
    // Gamma: mentioned 15m ago, then chatted 1m ago -> chatted wins and leads everyone.
    map = recordNativeChatMentionRecencyEntry(map, 'local\0gamma', 'mentioned', NOW - 15 * MINUTE)
    map = recordNativeChatMentionRecencyEntry(map, 'local\0gamma', 'chatted', NOW - 1 * MINUTE)

    const snapshot = buildNativeChatMentionRecencySnapshot(map, NOW)
    const ranked = rankNativeChatRoomMembers(MEMBERS, '', snapshot.recent)

    expect(ranked.recentCount).toBe(3)
    expect(ranked.matches.slice(0, 3).map((match) => match.value)).toEqual([
      'local\0gamma',
      'local\0alpha',
      'local\0beta'
    ])
    expect(snapshot.reasons.get('local\0gamma')).toEqual({
      kind: 'chatted',
      at: NOW - 1 * MINUTE
    })
    expect(snapshot.reasons.get('local\0alpha')).toEqual({
      kind: 'mentioned',
      at: NOW - 2 * MINUTE
    })
    expect(snapshot.reasons.get('local\0beta')).toEqual({
      kind: 'chatted',
      at: NOW - 5 * MINUTE
    })

    // Equal timestamps tie-break deterministically to 'chatted'.
    expect(resolveNativeChatMentionRecency({ chattedAt: NOW, mentionedAt: NOW })).toEqual({
      kind: 'chatted',
      at: NOW
    })
  })

  it('excludes the current bot ("Your other chats") from Recent and places it at the bottom of pickable bots', () => {
    let map: NativeChatMentionRecencyMap = {}
    // User just chatted in Current 5s ago, and with Beta 3m ago.
    map = recordNativeChatMentionRecencyEntry(map, 'local\0current', 'chatted', NOW - 5_000)
    map = recordNativeChatMentionRecencyEntry(map, 'local\0beta', 'chatted', NOW - 3 * MINUTE)

    const snapshot = buildNativeChatMentionRecencySnapshot(map, NOW)
    const bare = rankNativeChatRoomMembers(MEMBERS, '', snapshot.recent)

    expect(bare.recentCount).toBe(1)
    expect(bare.matches.map((match) => match.value)).toEqual([
      'local\0beta',
      'local\0alpha',
      'local\0gamma',
      'local\0current',
      'local\0paused'
    ])

    // Filtered search also keeps the current bot at the bottom of pickable matches.
    const samePrefix: RankableMember[] = [
      { name: 'Release bot', key: 'local\0self', recentKey: 'local\0self', own: true },
      { name: 'Release Scribe', key: 'local\0scribe', recentKey: 'local\0scribe' },
      {
        name: 'Release Paused',
        key: 'local\0paused',
        recentKey: 'local\0paused',
        unavailable: 'Paused'
      }
    ]
    const filtered = rankNativeChatRoomMembers(samePrefix, 'release', ['local\0self'])
    expect(filtered.recentCount).toBe(0)
    expect(filtered.matches.map((match) => match.value)).toEqual([
      'local\0scribe',
      'local\0self',
      'local\0paused'
    ])
  })

  it('keeps recency order, reasons, and reference clock frozen while the picker stays open', () => {
    let map: NativeChatMentionRecencyMap = recordNativeChatMentionRecencyEntry(
      {},
      'local\0alpha',
      'mentioned',
      NOW - 5 * MINUTE
    )
    let clock = NOW

    // Closed -> Open snapshots initial state.
    const opened = transitionNativeChatMentionRecencySnapshot(
      CLOSED_MENTION_RECENCY_SNAPSHOT,
      'tab-1',
      () => map,
      () => clock
    )
    expect(opened.sessionKey).toBe('tab-1')
    expect(opened.recent).toEqual(['local\0alpha'])
    expect(opened.now).toBe(NOW)

    // Record a brand new chat interaction and advance clock while picker remains open.
    map = recordNativeChatMentionRecencyEntry(map, 'local\0beta', 'chatted', NOW + 10_000)
    clock = NOW + 2 * MINUTE

    const stillOpen = transitionNativeChatMentionRecencySnapshot(
      opened,
      'tab-1',
      () => map,
      () => clock
    )
    expect(stillOpen).toBe(opened)
    expect(stillOpen.recent).toEqual(['local\0alpha'])
    expect(stillOpen.now).toBe(NOW)

    // Ranking while open still uses the frozen snapshot.
    const whileOpen = rankNativeChatRoomMembers(MEMBERS, '', stillOpen.recent)
    expect(whileOpen.recentCount).toBe(1)
    expect(whileOpen.matches[0]?.value).toBe('local\0alpha')

    // Close -> Reopen takes a fresh snapshot with Beta now leading.
    const closed = transitionNativeChatMentionRecencySnapshot(
      stillOpen,
      null,
      () => map,
      () => clock
    )
    expect(closed.sessionKey).toBeNull()

    const reopened = transitionNativeChatMentionRecencySnapshot(
      closed,
      'tab-1',
      () => map,
      () => clock
    )
    expect(reopened.recent).toEqual(['local\0beta', 'local\0alpha'])
    expect(reopened.now).toBe(NOW + 2 * MINUTE)
    expect(reopened.reasons.get('local\0beta')).toEqual({
      kind: 'chatted',
      at: NOW + 10_000
    })
  })

  it('migrates legacy string-array mentions without fabricating timestamps and enforces bounded cap', () => {
    const migrated = parseNativeChatMentionRecency([
      'local\0legacy-1',
      'local\0legacy-2',
      'local\0legacy-1',
      ''
    ])
    const snapshot = buildNativeChatMentionRecencySnapshot(migrated, NOW)
    expect(snapshot.recent).toEqual(['local\0legacy-1', 'local\0legacy-2'])
    expect(snapshot.reasons.get('local\0legacy-1')).toBeUndefined()
    expect(snapshot.reasons.get('local\0legacy-2')).toBeUndefined()

    // Corrupt payloads degrade safely without throwing.
    expect(parseNativeChatMentionRecency(null)).toEqual({})
    expect(parseNativeChatMentionRecency('corrupt')).toEqual({})
    expect(parseNativeChatMentionRecency({ v: 2, entries: { bad: { chattedAt: -1 } } })).toEqual({})

    // Round-trip serialization preserves both timestamped and legacy entries, with timestamped first.
    const updated = recordNativeChatMentionRecencyEntry(migrated, 'local\0fresh', 'chatted', NOW)
    const roundTripped = parseNativeChatMentionRecency(
      JSON.parse(serializeNativeChatMentionRecency(updated))
    )
    const afterRoundTrip = buildNativeChatMentionRecencySnapshot(roundTripped, NOW)
    expect(afterRoundTrip.recent).toEqual(['local\0fresh', 'local\0legacy-1', 'local\0legacy-2'])
    expect(afterRoundTrip.reasons.get('local\0fresh')).toEqual({ kind: 'chatted', at: NOW })
    expect(afterRoundTrip.reasons.get('local\0legacy-1')).toBeUndefined()

    // Bounded cap eviction keeps the most recent entries and drops the oldest.
    let capped: NativeChatMentionRecencyMap = {}
    const total = MAX_NATIVE_CHAT_MENTION_RECENCY_ENTRIES + 12
    for (let i = 0; i < total; i++) {
      capped = recordNativeChatMentionRecencyEntry(capped, `local\0bot-${i}`, 'chatted', NOW + i)
    }
    const keys = Object.keys(capped)
    expect(keys).toHaveLength(MAX_NATIVE_CHAT_MENTION_RECENCY_ENTRIES)
    expect(capped[`local\0bot-${total - 1}`]?.chattedAt).toBe(NOW + total - 1)
    expect(capped['local\0bot-0']).toBeUndefined()
  })

  it('merges persisted and unpersisted recency maps keeping newest timestamps and bounded cap', () => {
    const persisted: NativeChatMentionRecencyMap = {
      'local\0old': { chattedAt: 500 },
      'local\0legacy': { legacyOrder: 2 },
      'local\0upgraded': { legacyOrder: 0 }
    }
    // Empty unpersisted map returns persisted unchanged without copying.
    expect(mergeNativeChatMentionRecencyMaps(persisted, {})).toBe(persisted)

    const unpersisted: NativeChatMentionRecencyMap = {
      'local\0old': { chattedAt: 400, mentionedAt: 1500 },
      'local\0new': { chattedAt: 2000 },
      'local\0legacy': { legacyOrder: 0 },
      'local\0upgraded': { chattedAt: 1000 }
    }
    const merged = mergeNativeChatMentionRecencyMaps(persisted, unpersisted)
    expect(merged['local\0old']).toEqual({ chattedAt: 500, mentionedAt: 1500 })
    expect(merged['local\0new']).toEqual({ chattedAt: 2000 })
    expect(merged['local\0legacy']).toEqual({ legacyOrder: 0 })
    expect(merged['local\0upgraded']).toEqual({ chattedAt: 1000 })

    // Prunes to maxEntries keeping newest interactions.
    const pruned = mergeNativeChatMentionRecencyMaps(persisted, unpersisted, 2)
    expect(Object.keys(pruned)).toEqual(['local\0new', 'local\0old'])
  })
})
