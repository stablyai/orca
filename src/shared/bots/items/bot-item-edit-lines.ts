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

/** `to`: null when the edit cleared the field, undefined when the event doesn't say. */
function words(
  field: string,
  to: string | null | undefined,
  inline: boolean,
  t: Translate
): string | null {
  const value = { value: VALUE }
  switch (field) {
    case 'title':
      return inline
        ? t('bots.items.activity.renamed', 'renamed this to {{value}}', value)
        : t('bots.items.activity.titleChanged', 'changed the title')
    case 'description':
      return to === null
        ? t('bots.items.activity.descriptionRemoved', 'removed the description')
        : inline
          ? t('bots.items.activity.descriptionSet', 'set the description to {{value}}', value)
          : t('bots.items.activity.descriptionChanged', 'changed the description')
    case 'doneMeans':
      return to === null
        ? t('bots.items.activity.doneMeansRemoved', 'removed done means')
        : inline
          ? t('bots.items.activity.doneMeansSet', 'set done means to {{value}}', value)
          : t('bots.items.activity.doneMeansChanged', 'changed done means')
    default:
      return null
  }
}

function text(change: unknown, side: 'from' | 'to'): string | null | undefined {
  const value: unknown =
    typeof change === 'object' && change !== null ? Reflect.get(change, side) : undefined
  return value === null || value === '' ? null : typeof value === 'string' ? value : undefined
}

function fitsSentence(field: string, to: string | null | undefined): boolean {
  return (
    Boolean(to?.trim()) && !/[\r\n]/.test(to!) && (field === 'title' || to!.length <= INLINE_MAX)
  )
}

/** Never empty: an edit this build can't read still says the item was edited. */
export function botItemEditLines(data: BotItemEvent['data'], t: Translate): BotItemEditLine[] {
  const fields = typeof data.fields === 'object' && data.fields !== null ? data.fields : {}
  const lines = Object.entries(fields).flatMap(([field, change]) => {
    const to = text(change, 'to')
    const inline = fitsSentence(field, to)
    const sentence = words(field, to, inline, t)
    if (sentence === null) {
      return []
    }
    const [lead = '', tail = ''] = sentence.split(VALUE)
    return [
      {
        field,
        lead,
        value: inline ? (to ?? '') : '',
        tail,
        before: text(change, 'from') ?? '',
        after: inline ? '' : (to ?? '')
      }
    ]
  })
  return lines.length > 0
    ? lines
    : [
        {
          field: 'item',
          lead: t('bots.items.activity.edited', 'edited this item'),
          value: '',
          tail: '',
          before: '',
          after: ''
        }
      ]
}
