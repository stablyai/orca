import { describe, expect, it } from 'vitest'
import {
  assignBotToSquad,
  BOT_SQUAD_MAX_COUNT,
  BOT_SQUAD_MAX_MEMBERS,
  createBotSquad,
  deleteBotSquad,
  linkBotSquadGroup,
  normalizeBotSquadFolds,
  normalizeBotSquadName,
  normalizeBotSquads,
  pruneBotSquadFolds,
  updateBotSquadMembers,
  type BotSquad
} from './bot-squads'
import { buildBotSidebarSquadRows } from './bot-squad-layout'
import {
  formatBotSquadSelectorError,
  resolveBotSquadSelector,
  tryAssignBotToSquad
} from './bot-squad-selector'
import { proposalCreateParams } from './bot-proposal'
import { DEFAULT_BOT_SIDEBAR_VIEW } from './bot-sidebar-view'

type TestBot = {
  id: string
  name: string
  paused: boolean
  sidebarOrder?: number
  createdAt: number
}
type TestGroup = { id: string; name: string; sidebarOrder?: number; createdAt: number }

const botEntry = (id: string, name: string, opts: Partial<TestBot> = {}) => ({
  kind: 'bot' as const,
  id: `local/${id}`,
  bot: { id, name, paused: false, createdAt: 100, ...opts },
  home: { id: `fw-${id}` }
})

const groupEntry = (id: string, name: string, opts: Partial<TestGroup> = {}) => ({
  kind: 'group' as const,
  id: `local/${id}`,
  group: { id, name, createdAt: 100, ...opts },
  home: { id: `fw-${id}` }
})

describe('bot-squads normalization & invariants', () => {
  it('drops malformed records and deduplicates squad ids, bots, and linked groups across squads', () => {
    const normalized = normalizeBotSquads([
      null,
      { id: '', name: 'Bad' },
      {
        id: 'sq-1',
        name: '  VideoStudio Squad  ',
        memberKeys: ['local/a', 'local/b', 'local/a'],
        groupKey: 'local/g1',
        createdAt: 500
      },
      { id: 'sq-1', name: 'Duplicate id', memberKeys: ['local/c'] },
      { id: 'sq-2', name: 'Bad\nName', memberKeys: ['local/c'] },
      {
        id: 'sq-3',
        name: 'Moodio Squad',
        memberKeys: ['local/b', 'local/c'],
        groupKey: 'local/g1',
        sidebarOrder: 2,
        createdAt: 600
      }
    ])

    expect(normalized).toEqual([
      {
        id: 'sq-1',
        name: 'VideoStudio Squad',
        memberKeys: ['local/a', 'local/b'],
        groupKey: 'local/g1',
        createdAt: 500
      },
      {
        id: 'sq-3',
        name: 'Moodio Squad',
        memberKeys: ['local/c'],
        sidebarOrder: 2,
        createdAt: 600
      }
    ])
  })

  it('maintains exclusive membership on create, move, update, and preserves members on delete', () => {
    let squads: BotSquad[] = []
    squads = createBotSquad(squads, {
      id: 'sq-video',
      name: 'VideoStudio Squad',
      memberKeys: ['local/leader', 'local/qa'],
      groupKey: 'local/g-video',
      now: 1000
    })
    squads = createBotSquad(squads, {
      id: 'sq-moodio',
      name: 'Moodio Squad',
      memberKeys: ['local/qa', 'local/pm'],
      now: 2000
    })
    expect(squads.find((s) => s.id === 'sq-video')?.memberKeys).toEqual(['local/leader'])
    expect(squads.find((s) => s.id === 'sq-moodio')?.memberKeys).toEqual(['local/qa', 'local/pm'])

    // Moving to an invalid squad id is a no-op (never silently orphans or drops membership).
    expect(assignBotToSquad(squads, 'local/leader', 'does-not-exist')).toEqual(squads)

    // Moving to null returns the bot to top level.
    squads = assignBotToSquad(squads, 'local/qa', null)
    expect(squads.find((s) => s.id === 'sq-moodio')?.memberKeys).toEqual(['local/pm'])

    // Updating members steals bots cleanly from other squads.
    squads = updateBotSquadMembers(squads, 'sq-video', ['local/leader', 'local/pm'])
    expect(squads.find((s) => s.id === 'sq-moodio')?.memberKeys).toEqual([])
    expect(squads.find((s) => s.id === 'sq-video')?.memberKeys).toEqual([
      'local/leader',
      'local/pm'
    ])

    // Linking a group chat moves exclusive ownership of that group key.
    squads = linkBotSquadGroup(squads, 'sq-moodio', 'local/g-video')
    expect(squads.find((s) => s.id === 'sq-video')?.groupKey).toBeUndefined()
    expect(squads.find((s) => s.id === 'sq-moodio')?.groupKey).toBe('local/g-video')

    // Deleting a squad leaves remaining squads intact and prunes dead folds.
    const remaining = deleteBotSquad(squads, 'sq-video')
    expect(remaining.map((s) => s.id)).toEqual(['sq-moodio'])
    expect(
      pruneBotSquadFolds(
        normalizeBotSquadFolds({ 'sq-video': 'folded', 'sq-moodio': 'open', bad: 'maybe' }),
        remaining
      )
    ).toEqual({ 'sq-moodio': 'open' })
  })

  it('preserves source membership when moving a bot into a full target squad and enforces max squad cap', () => {
    const fullMembers = Array.from({ length: BOT_SQUAD_MAX_MEMBERS }, (_, i) => `local/m-${i}`)
    const squads: BotSquad[] = [
      { id: 'sq-source', name: 'Source', memberKeys: ['local/mover'], createdAt: 100 },
      { id: 'sq-full', name: 'Full', memberKeys: fullMembers, createdAt: 200 }
    ]

    // Moving a bot from sq-source into a full sq-full must not eject it from sq-source.
    const afterFullMove = assignBotToSquad(squads, 'local/mover', 'sq-full')
    expect(afterFullMove.find((s) => s.id === 'sq-source')?.memberKeys).toEqual(['local/mover'])
    expect(afterFullMove.find((s) => s.id === 'sq-full')?.memberKeys).toHaveLength(
      BOT_SQUAD_MAX_MEMBERS
    )

    // createBotSquad enforces BOT_SQUAD_MAX_COUNT without dropping existing squads.
    const atCap: BotSquad[] = Array.from({ length: BOT_SQUAD_MAX_COUNT }, (_, i) => ({
      id: `sq-${i}`,
      name: `Squad ${i}`,
      memberKeys: [],
      createdAt: i
    }))
    const afterCreateAtCap = createBotSquad(atCap, {
      id: 'sq-overflow',
      name: 'Overflow',
      now: 999
    })
    expect(afterCreateAtCap).toHaveLength(BOT_SQUAD_MAX_COUNT)
    expect(afterCreateAtCap.some((s) => s.id === 'sq-overflow')).toBe(false)
    expect(afterCreateAtCap[BOT_SQUAD_MAX_COUNT - 1]?.id).toBe(`sq-${BOT_SQUAD_MAX_COUNT - 1}`)
  })

  it('rejects Unicode format characters and prototype-polluting keys', () => {
    expect(normalizeBotSquadName('Team\u200BZeroWidth')).toBeNull()
    expect(normalizeBotSquadName('Team\u202ERtlOverride')).toBeNull()

    const normalized = normalizeBotSquads([
      { id: '__proto__', name: 'BadProto', memberKeys: ['local/a'], createdAt: 1 },
      { id: 'constructor', name: 'BadCtor', memberKeys: ['local/b'], createdAt: 2 },
      { id: 'prototype', name: 'BadPrototype', memberKeys: ['local/c'], createdAt: 3 },
      {
        id: 'sq-clean',
        name: 'Clean Squad',
        memberKeys: ['__proto__', 'constructor', 'local/ok', 'local/bad\u200B'],
        groupKey: 'prototype',
        createdAt: 4
      }
    ])
    expect(normalized).toEqual([
      { id: 'sq-clean', name: 'Clean Squad', memberKeys: ['local/ok'], createdAt: 4 }
    ])

    const folds = normalizeBotSquadFolds({
      constructor: 'folded',
      prototype: 'open',
      'sq\u200B': 'folded',
      'sq-clean': 'folded'
    })
    expect(Object.keys(folds)).toEqual(['sq-clean'])
  })
})

describe('buildBotSidebarSquadRows layout & sorting', () => {
  it('nests squad members and linked group without duplicating them at top level, and hides children when folded', () => {
    const entries = [
      botEntry('copilot', 'Peter Copilot', { sidebarOrder: 0 }),
      botEntry('leader', 'VideoStudio Leader', { sidebarOrder: 1 }),
      botEntry('qa', 'VideoStudio QA', { sidebarOrder: 2 }),
      groupEntry('g-video', 'VideoStudio Team', { sidebarOrder: 3 }),
      groupEntry('g-free', 'General Chat', { sidebarOrder: 4 })
    ]
    const squads: BotSquad[] = [
      {
        id: 'sq-video',
        name: 'VideoStudio Squad',
        memberKeys: ['local/leader', 'local/qa', 'local/deleted-orphan'],
        groupKey: 'local/g-video',
        sidebarOrder: 1,
        createdAt: 100
      }
    ]

    const expanded = buildBotSidebarSquadRows({
      entries,
      squads,
      view: DEFAULT_BOT_SIDEBAR_VIEW,
      activityOf: () => ({ asleep: false, signal: null, activityAt: 0 }),
      factsOf: (entry) =>
        entry.id === 'local/leader'
          ? { status: 'working', unread: false, paused: false }
          : { status: 'inactive', unread: true, paused: false },
      isFolded: () => false
    })

    expect(expanded.map((row) => [row.kind, row.id, row.depth])).toEqual([
      ['bot', 'local/copilot', 0],
      ['squad', 'squad:sq-video', 0],
      ['group', 'local/g-video', 1],
      ['bot', 'local/leader', 1],
      ['bot', 'local/qa', 1],
      ['group', 'local/g-free', 0]
    ])
    const squadRow = expanded[1]!
    expect(squadRow.kind === 'squad' && squadRow.summary).toEqual({
      memberCount: 2,
      workingCount: 1,
      attentionCount: 0,
      unreadCount: 1
    })

    const collapsed = buildBotSidebarSquadRows({
      entries,
      squads,
      view: DEFAULT_BOT_SIDEBAR_VIEW,
      activityOf: () => ({ asleep: false, signal: null, activityAt: 0 }),
      isFolded: () => true
    })
    expect(collapsed.map((row) => [row.kind, row.id])).toEqual([
      ['bot', 'local/copilot'],
      ['squad', 'squad:sq-video'],
      ['group', 'local/g-free']
    ])
  })

  it('ranks squads by busiest member (including member creation-time fallback) in smart/recent sort', () => {
    const entries = [
      botEntry('solo', 'Solo', { createdAt: 500 }),
      botEntry('fresh', 'Fresh Bot', { createdAt: 900 }),
      botEntry('alert', 'Alert Bot', { createdAt: 100 })
    ]
    const squads: BotSquad[] = [
      { id: 'sq-fresh', name: 'Fresh Squad', memberKeys: ['local/fresh'], createdAt: 200 },
      { id: 'sq-alert', name: 'Alert Squad', memberKeys: ['local/alert'], createdAt: 150 }
    ]

    const smartRows = buildBotSidebarSquadRows({
      entries,
      squads,
      view: { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'smart' },
      activityOf: (entry) => ({
        asleep: false,
        signal: entry.id === 'local/alert' ? 'attention' : null,
        activityAt: 0
      }),
      isFolded: () => true
    })
    // Needs-you squad first, then squad with newest member creation time (900 > 500), then Solo.
    expect(smartRows.map((row) => row.id)).toEqual([
      'squad:sq-alert',
      'squad:sq-fresh',
      'local/solo'
    ])
  })

  it('resolves squad selectors by exact id or unambiguous name, rejects ambiguous duplicates, and forwards proposal squadId', () => {
    const squads: BotSquad[] = [
      { id: 'sq-1', name: 'Core Team', memberKeys: [], createdAt: 1 },
      { id: 'sq-2', name: 'core team', memberKeys: [], createdAt: 2 },
      { id: 'sq-3', name: 'Release', memberKeys: [], createdAt: 3 }
    ]

    expect(resolveBotSquadSelector(squads, 'sq-2')).toEqual({ ok: true, squad: squads[1] })
    expect(resolveBotSquadSelector(squads, ' release ')).toEqual({ ok: true, squad: squads[2] })

    const ambiguous = resolveBotSquadSelector(squads, 'Core Team')
    expect(ambiguous).toEqual({ ok: false, reason: 'ambiguous', matches: [squads[0], squads[1]] })
    if (!ambiguous.ok) {
      expect(formatBotSquadSelectorError('Core Team', ambiguous)).toContain('sq-1, sq-2')
    }
    expect(resolveBotSquadSelector(squads, 'missing')).toEqual({ ok: false, reason: 'not_found' })

    const params = proposalCreateParams(
      { name: 'QA Bot', purpose: 'Runs nightly smoke checks.', squadId: 'sq-3' },
      'claude',
      { templatePackages: false }
    )
    expect(params.squadId).toBe('sq-3')

    // tryAssignBotToSquad distinguishes assigned, missing squad, and full squad outcomes.
    const assigned = tryAssignBotToSquad(squads, 'local/qa', 'sq-3')
    expect(assigned.status).toBe('assigned')
    if (assigned.status === 'assigned') {
      expect(assigned.squad.memberKeys).toEqual(['local/qa'])
    }
    expect(tryAssignBotToSquad(squads, 'local/qa', 'sq-deleted')).toEqual({
      status: 'squad_not_found'
    })
    const fullSquad: BotSquad = {
      id: 'sq-full',
      name: 'Full Team',
      memberKeys: Array.from({ length: BOT_SQUAD_MAX_MEMBERS }, (_, i) => `local/m-${i}`),
      createdAt: 4
    }
    const fullOutcome = tryAssignBotToSquad([fullSquad], 'local/extra', 'sq-full')
    expect(fullOutcome.status).toBe('squad_full')
  })
})
