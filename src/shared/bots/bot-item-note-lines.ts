// What an item note says: quiet lines with item names as chips ("Added and moved … to In progress",
// "You moved … to …"), and the owner's comments as their own message with the item's chip. Each line
// is one translated sentence split around its chips. The desktop and the phone draw the same lines.
import type {
  BotItemNoteChat,
  BotItemNoteEntry,
  BotItemNoteItem,
  BotItemNoteView
} from './bot-item-note'
import { botItemStatusName } from './bot-item-status-name'
import {
  botAct,
  separateBotQuestions,
  botItemNoteAskPreview,
  NOTE_LINE_CHAT as CHAT,
  NOTE_LINE_ITEMS as ITEMS,
  splitNoteLineAround as around,
  type BotAct,
  type BotItemNoteAskPreview,
  type BotItemNoteLineChat,
  type BotItemNoteLineLink,
  type NoteLineAround as Around
} from './bot-item-note-acts'
import type { BotItemCommentImage } from './bot-items'
import { sliceAtCodeUnitLimit } from '../text/surrogate-safe-text-slice'
import { botSentence, chatName, chatSentence, type Translate } from './bot-item-note-sentences'

export type { BotItemNoteAskPreview, BotItemNoteLineChat, BotItemNoteLineLink }

export type BotItemNoteLine =
  | {
      kind: 'line'
      lead: string
      chat?: BotItemNoteLineChat
      link?: BotItemNoteLineLink
      items: BotItemNoteItem[]
      tail?: string
      detail?: string
      askPreview?: BotItemNoteAskPreview
    }
  | { kind: 'comment'; item: BotItemNoteItem; text: string; images?: BotItemCommentImage[] }

const ITEM_TEXT_MAX = 240

function short(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > ITEM_TEXT_MAX ? `${sliceAtCodeUnitLimit(line, ITEM_TEXT_MAX - 1)}…` : line
}

function byItem(entries: readonly BotItemNoteEntry[]): BotItemNoteEntry[][] {
  const items = new Map<string, BotItemNoteEntry[]>()
  for (const entry of entries) {
    items.set(entry.uid, [...(items.get(entry.uid) ?? []), entry])
  }
  return [...items.values()]
}

function chipOf(entries: readonly BotItemNoteEntry[]): BotItemNoteItem {
  const last = entries.at(-1)!
  return { uid: last.uid, number: last.number, title: last.title, status: last.status }
}

/** One act and destination, whatever language draws it. */
function actKey({ added, ...act }: { added: boolean } & BotAct): string {
  const to = act.act === 'move' ? act.to : act.act === 'link' ? JSON.stringify(act.link) : ''
  return `${added}|${act.act}|${to}`
}

/** The bot's own changes (or, with `by`, another of its chats'): each item once, at its final state;
 *  items that ended the same way share a line, in the order they first appear. */
function botLines(
  entries: readonly BotItemNoteEntry[],
  t: Translate,
  by?: BotItemNoteChat | 'other-agent' | null,
  separateQuestions = false
): BotItemNoteLine[] {
  const sentence = (act: { added: boolean } & BotAct): Around => {
    if (by === undefined) {
      return botSentence(act, t)
    }
    const name = chatName(by, t)
    const link = act.act === 'link' ? act.link : undefined
    return by && by !== 'other-agent'
      ? around(
          chatSentence(act, CHAT, t),
          { chatId: by.chatId, name, ...(by.home ? { home: true as const } : {}) },
          link
        )
      : around(chatSentence(act, name, t), undefined, link)
  }
  const lines = new Map<string, BotItemNoteLine & { kind: 'line' }>()
  for (const itemEntries of byItem(entries)) {
    const act = botAct(itemEntries)
    const questions = separateQuestions && separateBotQuestions(itemEntries, act, sentence)
    if (questions && questions.length) {
      questions.forEach((line, index) => lines.set(`ask:${line.items[0]!.uid}:${index}`, line))
      continue
    }
    const key = actKey(act)
    const same = lines.get(key)
    if (same) {
      const { askPreview: _dropped, ...rest } = same
      lines.set(key, { ...rest, items: [...same.items, chipOf(itemEntries)] })
    } else {
      const askPreview = act.act === 'ask' ? botItemNoteAskPreview(itemEntries) : undefined
      lines.set(key, {
        kind: 'line',
        ...sentence(act),
        items: [chipOf(itemEntries)],
        ...(askPreview ? { askPreview } : {})
      })
    }
  }
  return [...lines.values()]
}

/** The owner's changes from the Items tab: comments as their message, moves as one line. */
function ownerLines(entries: readonly BotItemNoteEntry[], t: Translate): BotItemNoteLine[] {
  const lines: BotItemNoteLine[] = []
  const moves = entries.flatMap((entry) => (entry.event === 'status' ? [entry] : []))
  const to = moves[0]?.to
  if (to !== undefined && moves.length > 1 && moves.every((entry) => entry.to === to)) {
    const count = moves.length
    lines.push({
      kind: 'line',
      ...(to === 'done'
        ? around(
            t('bots.items.chat.youMarkedManyDone', 'You marked {{count}} items done: {{items}}', {
              items: ITEMS,
              count
            })
          )
        : to === 'canceled'
          ? around(
              t('bots.items.chat.youCanceledMany', 'You canceled {{count}} items: {{items}}', {
                items: ITEMS,
                count
              })
            )
          : around(
              t(
                'bots.items.chat.youMovedMany',
                'You moved {{count}} items to {{status}}: {{items}}',
                { items: ITEMS, count, status: botItemStatusName(to, t) }
              )
            )),
      items: moves.map((entry) => chipOf([entry])),
      ...(moves[0]!.note ? { detail: short(moves[0]!.note) } : {})
    })
  } else {
    for (const entry of moves) {
      const closed = entry.to === 'done' || entry.to === 'canceled'
      const note = closed && entry.note ? { detail: short(entry.note) } : {}
      lines.push({
        kind: 'line',
        ...(entry.to === 'done'
          ? around(t('bots.items.chat.youMarked', 'You marked {{items}} done', { items: ITEMS }))
          : entry.to === 'canceled'
            ? around(t('bots.items.chat.youCanceled', 'You canceled {{items}}', { items: ITEMS }))
            : around(
                t('bots.items.chat.youMoved', 'You moved {{items}} to {{status}}', {
                  items: ITEMS,
                  status: botItemStatusName(entry.to, t)
                })
              )),
        items: [chipOf([entry])],
        ...note
      })
    }
  }
  for (const entry of entries) {
    if (entry.event === 'commented') {
      lines.push({
        kind: 'comment',
        item: chipOf([entry]),
        text: entry.text,
        ...(entry.images ? { images: entry.images } : {})
      })
    }
  }
  return lines
}

export function botItemNoteLines(
  note: BotItemNoteView,
  t: Translate,
  options?: { separateQuestions: boolean }
): BotItemNoteLine[] {
  const { by } = note
  if (by === 'owner') {
    return ownerLines(note.entries, t)
  }
  const author =
    by === 'bot' ? undefined : typeof by === 'object' || by === 'other-agent' ? by : null
  return botLines(note.entries, t, author, options?.separateQuestions)
}

/** A folded run of the owner's quick changes to one item: first → last status and how many. */
export function botItemNoteRunLine(
  run: NonNullable<BotItemNoteView['run']>,
  t: Translate
): BotItemNoteLine & { kind: 'line' } {
  const first = run[0]!.entries[0]!
  const last = run.at(-1)!.entries[0]!
  const from = first.event === 'status' ? first.from : first.status
  return {
    kind: 'line',
    ...around(t('bots.items.chat.youChanged', 'You changed {{items}}', { items: ITEMS })),
    items: [chipOf([last])],
    detail: t('bots.items.chat.changes', '{{from}} → {{to}} · {{count}} changes', {
      from: botItemStatusName(from, t),
      to: botItemStatusName(last.status, t),
      count: run.length
    })
  }
}

/** A note drawn only as quiet lines, which sit close to each other; an owner's comment is a message. */
export function botItemNoteIsQuiet(note: BotItemNoteView): boolean {
  return (
    note.run !== undefined ||
    note.by !== 'owner' ||
    !note.entries.some((entry) => entry.event === 'commented')
  )
}
