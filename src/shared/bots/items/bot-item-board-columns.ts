import type { BotItemGroups } from '../bot-item-groups'
import type { BotItemsListRead } from './bot-item-schema'
import type { BotItem, BotItemStatus } from './bot-items'

export type BotItemBoardColumn = {
  id: BotItemStatus
  items: BotItem[]
  total: number
  percent: number
}

const ORDER = ['needs_you', 'working', 'waiting', 'planned', 'done', 'canceled'] as const

export function projectBotItemsBoardColumns(
  groups: BotItemGroups,
  counts: BotItemsListRead['counts']
) {
  const byStatus: Record<BotItemStatus, BotItem[]> = {
    needs_you: [...groups.needs_you],
    working: [...groups.working],
    waiting: [...groups.waiting],
    planned: [...groups.planned],
    done: [],
    canceled: []
  }
  for (const item of groups.stale) {
    byStatus[item.status].push(item)
  }
  for (const item of groups.closed) {
    byStatus[item.status].push(item)
  }
  const done = Math.max(counts.done ?? 0, byStatus.done.length)
  const canceled = Math.max(counts.canceled ?? 0, byStatus.canceled.length)
  const activeTotal =
    byStatus.needs_you.length +
    byStatus.working.length +
    byStatus.waiting.length +
    byStatus.planned.length +
    done
  // Round cumulative boundaries so adjacent segments always fit the bar.
  let cumulative = 0
  let end = 0
  const columns: BotItemBoardColumn[] = []
  for (const id of ORDER) {
    const items = byStatus[id]
    if (id === 'waiting' && !items.length) {
      continue
    }
    const total = id === 'done' ? done : id === 'canceled' ? canceled : items.length
    const start = end
    if (id !== 'canceled' && activeTotal > 0) {
      cumulative += total
      end = Math.round((100 * cumulative) / activeTotal)
    }
    columns.push({ id, items, total, percent: end - start })
  }
  return { columns, activeTotal, done, snoozedItems: groups.snoozed }
}

export function boardColumnPage({ id, items, total }: BotItemBoardColumn, expanded: boolean) {
  const closed = id === 'done' || id === 'canceled'
  const shown = closed && !expanded ? items.slice(0, 3) : items
  const hiddenCount = total - shown.length
  return { shown, hiddenCount, read: hiddenCount > 0 && shown.length === items.length }
}
