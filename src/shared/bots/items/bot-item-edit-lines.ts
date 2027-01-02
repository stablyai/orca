// What an item edit says in Activity, one sentence per changed field; the desktop and the phone draw the same.
import type { BotItemEvent } from './bot-items'

type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string

export type BotItemEditLine = {
  field: string
  /** The sentence around its value. */
  lead: string
  value: string
  tail: string
  /** What opens under it: the old text, and the new one when the sentence doesn't show it. */
  before: string
  after: string
}

const VALUE = '\uE000'
// Longer text, or text with line breaks, opens under the sentence instead.
const INLINE_MAX = 140

function words(field: string, to: string, inline: boolean, t: Translate): string | null {
  const value = { value: VALUE }
  switch (field) {
    case 'title':
      return t('bots.items.activity.renamed', 'renamed this to {{value}}', value)
    case 'description':
      return !to
        ? t('bots.items.activity.descriptionRemoved', 'removed the description')
        : inline
          ? t('bots.items.activity.descriptionSet', 'set the description to {{value}}', value)
          : t('bots.items.activity.descriptionChanged', 'changed the description')
    case 'doneMeans':
      return !to
        ? t('bots.items.activity.doneMeansRemoved', 'removed done means')
        : inline
          ? t('bots.items.activity.doneMeansSet', 'set done means to {{value}}', value)
          : t('bots.items.activity.doneMeansChanged', 'changed done means')
    default:
      return null
  }
}

function text(change: unknown, side: 'from' | 'to'): string {
  const value: unknown =
    typeof change === 'object' && change !== null ? Reflect.get(change, side) : null
  return typeof value === 'string' ? value.trim() : ''
}

export function botItemEditLines(data: BotItemEvent['data'], t: Translate): BotItemEditLine[] {
  const fields = typeof data.fields === 'object' && data.fields !== null ? data.fields : {}
  return Object.entries(fields).flatMap(([field, change]) => {
    const to = text(change, 'to')
    const inline = field === 'title' || (to.length <= INLINE_MAX && !to.includes('\n'))
    const sentence = words(field, to, inline, t)
    if (sentence === null) {
      return []
    }
    const [lead = '', tail] = sentence.split(VALUE)
    return [
      {
        field,
        lead,
        value: tail === undefined ? '' : to,
        tail: tail ?? '',
        before: text(change, 'from'),
        after: inline ? '' : to
      }
    ]
  })
}
