// What a wish's card says and which answers it offers, the same on the desktop and the phone.
import { botMemoryLineFact } from '../../bot-memory-line-fact'
import type { BotWish, BotWishEdit, BotWishPage } from './bot-wish'
import { botWishTextChange, type BotWishTextChangeLine } from './bot-wish-text-change'

type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string

/** `both`: the bot is to combine today's line and the wish. */
export type BotWishAnswer = 'yes' | 'no' | 'both'

type BotWishCard = {
  /** What there is to know before the change itself. */
  sentence: string
  texts: { caption: string; lines: BotWishTextChangeLine[] }[]
  question: string | null
  answers: { answer: BotWishAnswer; label: string; detail?: string; recommended: boolean }[]
}

export const botWishFileName = (file: BotWish['file'], t: Translate): string =>
  file === 'soul' ? t('bots.wish.soul', 'Soul') : t('bots.wish.memory', 'Memory')

/** Its line in a list, which says what it would change. */
export function botWishListTitle({ file, title, fit }: BotWish, t: Translate): string {
  const values = { title, file: botWishFileName(file, t) }
  return fit === 'changed'
    ? t('bots.wish.listConflict', '{{file}} conflict: {{title}}', values)
    : t('bots.wish.list', '{{file}}: {{title}}', values)
}

export const botWishAbout = (what: string, name: string, t: Translate): string =>
  t('bots.wish.about', '{{what}}, asked for by {{name}}', { what, name })

/** Where a wish stands for an item: its key among what needs the owner, and what its page opens by. */
export const botWishKey = (id: string): string => `wish:${id}`
export const botWishIdOf = (key: string): string | null =>
  key.startsWith('wish:') ? key.slice(5) : null

/** The bot or somebody else has the next step, so it waits for no answer. */
export const botWishRests = ({ status }: Pick<BotWish, 'status'>): boolean => status !== 'open'

/** How a sentence calls somebody already named in full. */
const short = (name: string): string => (name.includes(',') ? name : name.split(/\s+/)[0]!)

/** Longer than this, an answer doesn't repeat it. */
const MAX_WORDS = 60

const oneLine = (text: string): boolean => !text.includes('\n')

function questionOf(file: BotWish['file'], edits: readonly BotWishEdit[], t: Translate): string {
  const [edit] = edits
  if (!edit || edits.length > 1 || !oneLine(edit.old) || !oneLine(edit.next)) {
    return t('bots.wish.askSeveral', 'Make this change?')
  }
  if (edit.old && edit.next) {
    return t('bots.wish.askChange', 'Change this line?')
  }
  if (file === 'memory') {
    return edit.next
      ? t('bots.wish.askRemember', 'Remember this?')
      : t('bots.wish.askForget', 'Forget this?')
  }
  return edit.next
    ? t('bots.wish.askAdd', 'Add this line?')
    : t('bots.wish.askRemove', 'Remove this line?')
}

/** Under the original line: what became of it, or that it went. */
function underOriginal(text: BotWishCard['texts'][number]): BotWishCard['texts'][number] {
  const became = text.lines.filter(({ parts }) => parts.some(({ kind }) => kind !== 'old'))
  return became.length > 0
    ? { ...text, lines: became.map((line) => ({ ...line, onlyNew: true })) }
    : text
}

export function botWishCard(page: BotWishPage, botName: string, t: Translate): BotWishCard {
  const { file, edits, text, today, why, fit } = page
  const name = botWishFileName(file, t)
  const somebody = t('bots.wish.somebody', 'Somebody')
  const asker = page.askedBy ?? somebody
  const wanted = {
    before: edits.map(({ old }) => old).join('\n'),
    after: edits.map(({ next }) => next).join('\n')
  }
  const change = (caption: string, before: string, after: string, named = { before, after }) => ({
    caption,
    lines: botWishTextChange({ before, after }, file, named)
  })
  const approve = {
    answer: 'yes',
    label: t('bots.wish.approve', 'Approve'),
    recommended: false
  } as const
  const decline = {
    answer: 'no',
    label: t('bots.wish.decline', 'Decline'),
    recommended: false
  } as const
  if (page.status !== 'open' && page.status !== 'told') {
    const shown = text ?? wanted
    return {
      sentence: why,
      texts: [change(name, shown.before, shown.after, wanted)],
      question: null,
      answers: []
    }
  }
  const wantedBy = t('bots.wish.wantedBy', 'Wanted by {{name}}', { name: asker })
  if (fit === 'there') {
    return {
      sentence: t('bots.wish.there', 'This is already saved.'),
      texts: [change(wantedBy, '', wanted.after || wanted.before)],
      question: null,
      answers: [{ ...approve, label: t('bots.wish.close', 'Close') }]
    }
  }
  if (fit === 'unread') {
    return {
      sentence: t('bots.wish.unread', '{{file}} can’t be read now.', { file: name }),
      texts: [change(wantedBy, wanted.before, wanted.after)],
      question: null,
      answers: [decline]
    }
  }
  if (fit !== 'changed') {
    return {
      sentence: why,
      texts: text
        ? [
            change(
              // The bot's own sentence names nobody it knows no name of.
              page.askedBy?.includes('@') ? botWishAbout(name, page.askedBy, t) : name,
              text.before,
              text.after,
              wanted
            )
          ]
        : [],
      question: questionOf(file, edits, t),
      answers: [approve, decline]
    }
  }
  const both = wanted.after
    ? [
        {
          answer: 'both',
          label: t('bots.wish.both', 'Both, {{bot}} combines them', { bot: botName }),
          recommended: true
        } as const
      ]
    : []
  if (!today || !text) {
    return {
      sentence: t('bots.wish.lineGone', 'This line has changed or was removed since then.'),
      texts: [change(wantedBy, wanted.before, wanted.after)],
      question: t('bots.wish.askGone', 'What should happen?'),
      answers: [...both, decline]
    }
  }
  const other = today.askedBy ?? somebody
  // The lines as they stand and as a yes saves them: a memory keeps its own date.
  const [was, saved] = [text.before.split(/\r?\n/), text.after.split(/\r?\n/)]
  const at = was.findIndex((line, index) => line !== saved[index])
  const line = was[at] ?? today.line
  // Compared with the original at today's date, so that no date looks new.
  let original = wanted.before
  if (file === 'memory') {
    const { date, text: fact } = botMemoryLineFact(line)
    const from = line.indexOf(fact, date ? line.indexOf(date) + date.length : 0)
    original = `${line.slice(0, from)}${botMemoryLineFact(original).text}${line.slice(from + fact.length)}`
  }
  const now = change(
    t('bots.wish.todayFor', '{{file}} today, approved for {{name}}', { file: name, name: other }),
    original,
    line
  )
  const [came = '', ...more] = now.lines.flatMap(({ parts }) =>
    parts.flatMap(({ kind, text }) =>
      kind === 'new' ? text.replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, '') : []
    )
  )
  const goes = came && came.length <= MAX_WORDS && more.length === 0 && !wanted.after.includes(came)
  return {
    sentence: t(
      'bots.wish.conflict',
      '{{name}}’s suggestion conflicts with {{other}}’s newer change.',
      {
        name: short(asker),
        other: short(other)
      }
    ),
    texts: [
      change(t('bots.wish.original', 'Original line'), wanted.before, wanted.before),
      underOriginal(now),
      underOriginal(change(wantedBy, original, wanted.after && (saved[at] ?? '')))
    ],
    question: t('bots.wish.askConflict', 'Which one should stay?'),
    answers: [
      ...both,
      {
        ...approve,
        label: t('bots.wish.theirs', '{{name}}’s version', { name: short(asker) }),
        ...(goes
          ? {
              detail: t('bots.wish.wordsGo', '{{name}}’s “{{words}}” goes away.', {
                name: short(other),
                words: came
              })
            }
          : {})
      },
      {
        ...decline,
        label: t('bots.wish.today', 'Today’s line'),
        detail: t('bots.wish.declines', '{{name}}’s wish is declined.', { name: short(asker) })
      }
    ]
  }
}
