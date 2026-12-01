// An item-scoped work turn's reply in its bot's Home Chat: an Orca note the person sees without
// waking Home; keyed by the triggering delivery so retries revise in place.
import { sliceAtCodeUnitLimit } from '../text/surrogate-safe-text-slice'
import type {
  AgentJournalItemBody,
  AgentJournalPlainStatusItem
} from '../agent-session/journal/agent-session-journal-types'

export const ITEM_TURN_REPLY_NOTE_PRESENTATION = 'bot-item-turn-reply'
export const ITEM_TURN_REPLY_NOTE_MAX_CHARS = 8_000

export type BotItemTurnReplyNote = {
  deliveryKey: string
  itemUid: string
  itemNumber: number
  itemTitle: string
  sessionId: string
  outcome: 'finished' | 'failed'
  reply: string
  at: number
}

export type BotItemTurnReplyNoteItem = AgentJournalPlainStatusItem & {
  itemTurnReply: BotItemTurnReplyNote
}

function clip(text: string, max: number): string {
  return text.length > max ? `${sliceAtCodeUnitLimit(text, max - 1).trimEnd()}…` : text
}

export function itemTurnHomeNoteClientMessageId(deliveryKey: string): string {
  return `bot-item-turn:${deliveryKey}`
}

export function makeItemTurnReplyNote(
  input: Omit<BotItemTurnReplyNote, 'reply'> & { reply: string }
): BotItemTurnReplyNote {
  return { ...input, reply: clip(input.reply.trim(), ITEM_TURN_REPLY_NOTE_MAX_CHARS) }
}

/** Plain text fallback for older clients that do not render `itemTurnReply` directly. */
export function itemTurnHomeNoteText(note: BotItemTurnReplyNote): string {
  const header = `Item #${note.itemNumber} · ${note.itemTitle}`
  return note.reply ? `${header}\n\n${note.reply}` : header
}

export function itemTurnHomeNoteBody(note: BotItemTurnReplyNote): BotItemTurnReplyNoteItem {
  return {
    kind: 'status',
    text: itemTurnHomeNoteText(note),
    presentation: ITEM_TURN_REPLY_NOTE_PRESENTATION,
    tone: note.outcome === 'failed' ? 'warning' : 'notice',
    itemTurnReply: note
  }
}

function readObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

export function itemTurnReplyNoteOf(body: AgentJournalItemBody): BotItemTurnReplyNote | null {
  if (!('itemTurnReply' in body)) {
    return null
  }
  const raw = readObject(body.itemTurnReply)
  if (
    !raw ||
    typeof raw.deliveryKey !== 'string' ||
    typeof raw.itemUid !== 'string' ||
    typeof raw.itemNumber !== 'number' ||
    typeof raw.itemTitle !== 'string' ||
    typeof raw.sessionId !== 'string' ||
    typeof raw.reply !== 'string' ||
    typeof raw.at !== 'number' ||
    (raw.outcome !== 'finished' && raw.outcome !== 'failed')
  ) {
    return null
  }
  return {
    deliveryKey: raw.deliveryKey,
    itemUid: raw.itemUid,
    itemNumber: raw.itemNumber,
    itemTitle: raw.itemTitle,
    sessionId: raw.sessionId,
    outcome: raw.outcome,
    reply: raw.reply,
    at: raw.at
  }
}
