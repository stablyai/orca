import { describe, expect, it } from 'vitest'
import {
  type BotReportingNode,
  type BotReportsToChange,
  buildBotReportingTree,
  planBotReportsAfterDelete,
  planBotReportsTo,
  type ReportingBot
} from './bot-reporting-line'

function saved(bots: ReportingBot[], changes: BotReportsToChange[]): ReportingBot[] {
  return bots.map((bot) => {
    const change = changes.find((entry) => entry.id === bot.id)
    if (!change) {
      return bot
    }
    return change.reportsTo ? { id: bot.id, reportsTo: change.reportsTo } : { id: bot.id }
  })
}

// Walks the stored ids with no guard of its own, so a loop or a missing manager fails the walk.
function managersAbove(bots: ReportingBot[], botId: string): number {
  let above = 0
  let next = bots.find((bot) => bot.id === botId)?.reportsTo
  while (next !== undefined) {
    above += 1
    if (above > bots.length) {
      throw new Error(`${botId} is on a loop`)
    }
    const manager = bots.find((bot) => bot.id === next)
    if (!manager) {
      throw new Error(`${botId} reports to ${next}, which is gone`)
    }
    next = manager.reportsTo
  }
  return above
}

function shape(nodes: BotReportingNode<ReportingBot>[]): string {
  return nodes
    .map(({ bot, reports }) => (reports.length > 0 ? `${bot.id}(${shape(reports)})` : bot.id))
    .join(' ')
}

// How many levels below the owner a read shows each bot.
function shownDepths(bots: ReportingBot[]): Map<string, number> {
  const depths = new Map<string, number>()
  const walk = (nodes: BotReportingNode<ReportingBot>[], depth: number): void => {
    for (const { bot, reports } of nodes) {
      depths.set(bot.id, depth)
      walk(reports, depth + 1)
    }
  }
  walk(buildBotReportingTree(bots), 0)
  return depths
}

type Outcomes = { saved: number; refused: number; deleted: number; damagedManager: number }

// A seeded run of saves and deletes. `damage` also stores lines no save would write, as a hand edit could.
function run(steps: number, damage: boolean): Outcomes {
  let state = 20261209
  const pick = (count: number): number => {
    state = (state * 1103515245 + 12345) % 2147483648
    return Math.floor(state / 65536) % count
  }
  const reachesOwner = (bots: ReportingBot[], botId: string): boolean => {
    try {
      return managersAbove(bots, botId) >= 0
    } catch {
      return false
    }
  }
  let bots: ReportingBot[] = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id }))
  const outcomes = { saved: 0, refused: 0, deleted: 0, damagedManager: 0 }
  for (let step = 0; step < steps; step += 1) {
    const ids = bots.map((bot) => bot.id)
    if (damage && pick(3) === 0) {
      const reportsTo = ['gone', ...ids][pick(ids.length + 1)]
      bots = saved(bots, [{ id: ids[pick(ids.length)], reportsTo }])
    }
    const whole = bots
      .filter((bot) => reachesOwner(bots, bot.id) && managersAbove(bots, bot.id) <= 1)
      .map((bot) => bot.id)
    const botId = ids[pick(ids.length)]
    const shownBefore = shownDepths(bots)
    let written: string[] = []
    if (pick(8) === 0) {
      const moved = planBotReportsAfterDelete(bots, botId)
      bots = saved(bots, moved).filter((bot) => bot.id !== botId)
      bots.push({ id: `new-${step}` })
      written = moved.map((change) => change.id)
      outcomes.deleted += 1
    } else {
      const managerId = [null, 'ghost', ...ids][pick(ids.length + 2)]
      if (managerId && managerId !== botId && ids.includes(managerId)) {
        outcomes.damagedManager += reachesOwner(bots, managerId) ? 0 : 1
      }
      const plan = planBotReportsTo(bots, botId, managerId)
      if (plan.ok) {
        const changes = [{ id: botId, reportsTo: plan.reportsTo }, ...plan.moved]
        bots = saved(bots, changes)
        written = changes.map((change) => change.id)
        outcomes.saved += 1
      } else {
        outcomes.refused += 1
      }
    }
    // Every bot the write saved, and every bot that had at most one bot above it on a line that
    // reached the owner before it, has at most one bot above it.
    for (const id of new Set([...written, ...whole])) {
      if (bots.some((bot) => bot.id === id)) {
        expect(managersAbove(bots, id)).toBeLessThanOrEqual(1)
      }
    }
    // The whole tree as a read shows it, bots the write never saved included: no bot ends up more than
    // one level down unless a stored line already had it deeper, and such a bot is not pushed further.
    for (const [id, depth] of shownDepths(bots)) {
      expect(depth).toBeLessThanOrEqual(Math.max(shownBefore.get(id) ?? 0, 1))
    }
  }
  return outcomes
}

describe('bot reporting lines', () => {
  it('stay loop-free, one level deep and never dangling through any run of saves and deletes', () => {
    const outcomes = run(600, false)
    expect(Math.min(outcomes.saved, outcomes.refused, outcomes.deleted)).toBeGreaterThan(20)
    expect(outcomes.damagedManager).toBe(0)
  })

  it('never save a bot onto a line that loops or names a missing bot, whatever was stored before', () => {
    // Long enough for the seed to reach a delete that opens a three-bot loop with a bot below it.
    expect(Math.min(...Object.values(run(8000, true)))).toBeGreaterThan(20)
  })

  it('files a new report under the top of its manager line, with its own reports, and refuses a loop', () => {
    const bots = [
      { id: 'a' },
      { id: 'b', reportsTo: 'a' },
      { id: 'c' },
      { id: 'd', reportsTo: 'c' }
    ]
    expect(planBotReportsTo(bots, 'c', 'b')).toEqual({
      ok: true,
      reportsTo: 'a',
      moved: [{ id: 'd', reportsTo: 'a' }]
    })
    expect(planBotReportsTo(bots, 'a', 'b')).toEqual({ ok: false, code: 'bot_reports_to_cycle' })
    expect(planBotReportsTo(bots, 'a', 'a')).toEqual({ ok: false, code: 'bot_reports_to_cycle' })
    expect(planBotReportsTo(bots, 'a', 'gone')).toEqual({
      ok: false,
      code: 'bot_reports_to_unknown'
    })
  })

  it('refuses a manager on a damaged line, and repairs a damaged line when that bot is saved or deleted', () => {
    const bots = [
      { id: 'a', reportsTo: 'b' },
      { id: 'b', reportsTo: 'a' },
      { id: 'c' },
      { id: 'orphan', reportsTo: 'gone' },
      { id: 'under-orphan', reportsTo: 'orphan' }
    ]
    expect(planBotReportsTo(bots, 'c', 'a')).toEqual({ ok: false, code: 'bot_reports_to_cycle' })
    for (const manager of ['orphan', 'under-orphan']) {
      expect(planBotReportsTo(bots, 'c', manager)).toEqual({
        ok: false,
        code: 'bot_reports_to_unknown'
      })
    }
    expect(planBotReportsTo(bots, 'orphan', 'c')).toEqual({
      ok: true,
      reportsTo: 'c',
      moved: [{ id: 'under-orphan', reportsTo: 'c' }]
    })
    expect(planBotReportsAfterDelete(bots, 'a')).toEqual([{ id: 'b', reportsTo: undefined }])
    expect(planBotReportsAfterDelete(bots, 'orphan')).toEqual([
      { id: 'under-orphan', reportsTo: undefined }
    ])
  })

  it('leaves no second level when a bot on a loop becomes top-level, by a clear or by a delete', () => {
    const pair = [
      { id: 'a', reportsTo: 'b' },
      { id: 'b', reportsTo: 'a' },
      { id: 'c', reportsTo: 'b' }
    ]
    // Cleared, a has b under it and c would sit under b: c is filed under a, and b is not saved again.
    expect(planBotReportsTo(pair, 'a', null)).toEqual({
      ok: true,
      reportsTo: undefined,
      moved: [{ id: 'c', reportsTo: 'a' }]
    })
    const ring = [
      { id: 'a', reportsTo: 'b' },
      { id: 'b', reportsTo: 'c' },
      { id: 'c', reportsTo: 'a' },
      { id: 'd', reportsTo: 'b' }
    ]
    // Without a, c is top-level with b under it, and d would sit under b.
    expect(planBotReportsAfterDelete(ring, 'a')).toEqual([
      { id: 'c', reportsTo: undefined },
      { id: 'd', reportsTo: 'c' }
    ])
  })

  it('builds a finite tree from records no save would write', () => {
    const tree = buildBotReportingTree([
      { id: 'loop-1', reportsTo: 'loop-2' },
      { id: 'loop-2', reportsTo: 'loop-1' },
      { id: 'under-loop', reportsTo: 'loop-1' },
      { id: 'self', reportsTo: 'self' },
      { id: 'orphan', reportsTo: 'gone' },
      { id: 'deep', reportsTo: 'under-loop' }
    ])
    expect(shape(tree)).toBe('loop-1(under-loop(deep)) loop-2 self orphan')
  })

  it('moves a deleted bot’s reports up to its manager', () => {
    const bots = [
      { id: 'top' },
      { id: 'mid', reportsTo: 'top' },
      { id: 'low', reportsTo: 'mid' },
      { id: 'side', reportsTo: 'top' }
    ]
    expect(planBotReportsAfterDelete(bots, 'mid')).toEqual([{ id: 'low', reportsTo: 'top' }])
    expect(planBotReportsAfterDelete(bots, 'top')).toEqual([
      { id: 'mid', reportsTo: undefined },
      { id: 'side', reportsTo: undefined }
    ])
  })
})
