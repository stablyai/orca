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

describe('bot reporting lines', () => {
  it('stay loop-free, one level deep and never dangling through any run of saves and deletes', () => {
    let state = 20261209
    const pick = (count: number): number => {
      state = (state * 1103515245 + 12345) % 2147483648
      return Math.floor(state / 65536) % count
    }
    let bots: ReportingBot[] = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id }))
    const outcomes = { saved: 0, refused: 0, deleted: 0 }
    for (let step = 0; step < 600; step += 1) {
      const ids = bots.map((bot) => bot.id)
      const botId = ids[pick(ids.length)]
      if (pick(8) === 0) {
        bots = saved(bots, planBotReportsAfterDelete(bots, botId)).filter((bot) => bot.id !== botId)
        bots.push({ id: `new-${step}` })
        outcomes.deleted += 1
      } else {
        const plan = planBotReportsTo(bots, botId, [null, 'ghost', ...ids][pick(ids.length + 2)])
        if (plan.ok) {
          bots = saved(bots, [{ id: botId, reportsTo: plan.reportsTo }, ...plan.moved])
          outcomes.saved += 1
        } else {
          outcomes.refused += 1
        }
      }
      expect(Math.max(...bots.map((bot) => managersAbove(bots, bot.id)))).toBeLessThanOrEqual(1)
    }
    expect(Math.min(outcomes.saved, outcomes.refused, outcomes.deleted)).toBeGreaterThan(20)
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
