// An item status as people read it, and a group's title; the desktop and the phone both say it here.
import { botItemPriority, type BotItemPriority, type BotItemStatus } from './bot-items'

type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string

export function botItemPriorityName(priority: BotItemPriority | undefined, t: Translate): string {
  switch (botItemPriority(priority)) {
    case 'urgent':
      return t('bots.items.priority.urgent', 'Urgent')
    case 'high':
      return t('bots.items.priority.high', 'High')
    case 'normal':
      return t('bots.items.priority.normal', 'Normal')
    case 'low':
      return t('bots.items.priority.low', 'Low')
  }
}

export function botItemStatusName(status: BotItemStatus, t: Translate): string {
  switch (status) {
    case 'planned':
      return t('bots.items.status.planned', 'Planned')
    case 'working':
      return t('bots.items.status.working', 'In progress')
    case 'waiting':
      return t('bots.items.status.waiting', 'Waiting')
    case 'needs_you':
      return t('bots.items.status.needsYou', 'Needs you')
    case 'done':
      return t('bots.items.status.done', 'Done')
    case 'canceled':
      return t('bots.items.status.canceled', 'Canceled')
  }
}

/** A group's title: a status's name, or Snoozed, Stale or Closed. */
export function botItemGroupName(
  id: BotItemStatus | 'snoozed' | 'stale' | 'closed',
  t: Translate,
  priority: BotItemPriority = 'normal'
): string {
  const group = unrankedGroupName(id, t)
  return priority === 'normal'
    ? group
    : t('bots.items.priority.group', '{{group}} · {{priority}}', {
        group,
        priority: botItemPriorityName(priority, t)
      })
}

function unrankedGroupName(
  id: BotItemStatus | 'snoozed' | 'stale' | 'closed',
  t: Translate
): string {
  if (id === 'snoozed') {
    return t('bots.items.group.snoozed', 'Snoozed')
  }
  if (id === 'stale') {
    return t('bots.items.group.stale', 'Stale')
  }
  return id === 'closed' ? t('bots.items.group.closed', 'Closed') : botItemStatusName(id, t)
}
