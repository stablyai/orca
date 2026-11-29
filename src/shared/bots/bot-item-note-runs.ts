// How a chat draws item changes: the item mail the bot reads stays hidden (its note shows the change),
// the agent's note that only links workers to items joins those workers' Started rows next to it,
// the owner's quick changes to one item, with nothing shown between them, fold into the first, and the
// bot's notes in one turn, with only tool work between them, fold into the first (its row stays put
// while a live turn adds to it, and shows the latest note's time).
import type { NativeChatMessage } from '../native-chat/native-chat-types'
import { isNativeChatOrcaCard } from '../native-chat/native-chat-orca-card'
import { nativeChatRowRendersContent } from '../native-chat/transcript/row-content/native-chat-row-content'
import { nativeChatRowRendersProse } from '../native-chat/transcript/folding/native-chat-trailing-run'
import { BOT_ITEM_MAIL_SENDER } from './bot-item-mail-sender'
import type { BotItemNoteItem, BotItemNoteView } from './bot-item-note'

/** Item mail ids: only Orca's item code mints one, as no send, ask or reply takes a caller's message id. */
export const BOT_ITEM_MAIL_ID_PREFIX = 'msg_item_'

export function isBotItemMail(message: NativeChatMessage): boolean {
  const mail = message.from?.orchestration
  return (
    mail?.message === 'mail-notice' &&
    mail.messages.length > 0 &&
    mail.messages.every((entry) => entry.from === BOT_ITEM_MAIL_SENDER)
  )
}

/** The item one owner status change moved, or null. */
function ownerMoveOf(message: NativeChatMessage): string | null {
  const note = message.botItemNote
  const entry = note?.by === 'owner' && note.entries.length === 1 ? note.entries[0] : undefined
  return entry?.event === 'status' ? entry.uid : null
}

/** Item mail, a folded note, or a row with nothing to draw. */
export function rowDrawsNothing(message: NativeChatMessage): boolean {
  return (
    isBotItemMail(message) ||
    (!isNativeChatOrcaCard(message) && !nativeChatRowRendersContent(message.blocks))
  )
}

const hiddenRows = new WeakMap<NativeChatMessage, NativeChatMessage>()

function hidden(message: NativeChatMessage): NativeChatMessage {
  let row = hiddenRows.get(message)
  if (!row) {
    row = { ...message, blocks: [], botItemNote: undefined }
    hiddenRows.set(message, row)
  }
  return row
}

/** Same length and order as `messages`, so per-row facts (`turnKeys`) still line up. */
export function foldBotItemNotes<T extends readonly NativeChatMessage[]>(
  messages: T,
  turnKeys: readonly (string | undefined)[] = []
): T | NativeChatMessage[] {
  if (!messages.some((message) => message.botItemNote || isBotItemMail(message))) {
    return messages
  }
  const out = messages.map((message) => (isBotItemMail(message) ? hidden(message) : message))
  joinWorkerLinksToStarts(out, turnKeys)
  foldOwnerMoves(messages, out)
  foldBotTurnNotes(out, turnKeys)
  for (const [index, row] of out.entries()) {
    if (row !== messages[index]) {
      out[index] = lastFolded(messages[index]!, row)
    }
  }
  return out
}

/** Each source row's folded row as last built, so rebuilding unchanged history keeps row identity. */
const foldedRows = new WeakMap<NativeChatMessage, NativeChatMessage>()

function lastFolded(source: NativeChatMessage, row: NativeChatMessage): NativeChatMessage {
  const last = foldedRows.get(source)
  if (last && sameFolded(last, row, 0)) {
    return last
  }
  foldedRows.set(source, row)
  return row
}

/** Folds rebuild a row's note a few levels down from parts they reuse, so deeper parts compare by reference. */
function sameFolded(a: unknown, b: unknown, depth: number): boolean {
  if (Object.is(a, b)) {
    return true
  }
  if (depth > 3 || typeof a !== 'object' || typeof b !== 'object' || !a || !b) {
    return false
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => sameFolded(item, b[index], depth + 1))
    )
  }
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const keys = Object.keys(left)
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && sameFolded(left[key], right[key], depth + 1))
  )
}

const DISPATCH_REF = 'dispatch:'

/** The Dispatches a note of the bot's links, when linking them is all it does; else null. */
function linkedDispatches(message: NativeChatMessage): string[] | null {
  const note = message.botItemNote
  if (note?.by !== 'bot' || note.entries.length === 0) {
    return null
  }
  const ids: string[] = []
  for (const entry of note.entries) {
    if (entry.event !== 'linked' || entry.refs.length === 0) {
      return null
    }
    for (const ref of entry.refs) {
      if (!ref.startsWith(DISPATCH_REF)) {
        return null
      }
      ids.push(ref.slice(DISPATCH_REF.length))
    }
  }
  return ids
}

/** Matched by Dispatch id, never by name. A link line joins each worker's Started row ("Started X for
 *  item") when that row is in its own turn or next to it, nothing drawn between, on either side; a
 *  link far from its start, another chat's or the owner's, or one naming a worker this chat never
 *  started keeps its own line. */
function joinWorkerLinksToStarts(
  out: NativeChatMessage[],
  turnKeys: readonly (string | undefined)[]
): void {
  const startsById = new Map<string, number[]>()
  out.forEach((message, index) => {
    const id = message.agentStart ? message.agentStartDispatchId : undefined
    if (id) {
      startsById.set(id, [...(startsById.get(id) ?? []), index])
    }
  })
  if (startsById.size === 0) {
    return
  }
  const joins = new Map<number, BotItemNoteItem[]>()
  out.forEach((message, index) => {
    const ids = linkedDispatches(message)
    if (!ids) {
      return
    }
    const turn = turnKeys[index]
    const nearby = (start: number): boolean => {
      if (turn !== undefined && turnKeys[start] === turn) {
        return true
      }
      // The link may land just before its start, whose card the host appends a moment later.
      for (let between = Math.min(start, index) + 1; between < Math.max(start, index); between++) {
        if (!rowDrawsNothing(out[between]!)) {
          return false
        }
      }
      return true
    }
    const joined = ids.map((id) => ({ id, start: startsById.get(id)?.find(nearby) }))
    if (joined.some(({ start }) => start === undefined)) {
      return
    }
    for (const { id, start } of joined) {
      const items = linkedItems(message.botItemNote!, `${DISPATCH_REF}${id}`)
      const kept = (joins.get(start!) ?? []).filter(
        (item) => !items.some((linked) => linked.uid === item.uid)
      )
      joins.set(start!, [...kept, ...items])
    }
    out[index] = hidden(message)
  })
  for (const [start, items] of joins) {
    out[start] = joinedStart(out[start]!, items)
  }
}

/** Each Started row as last joined, so a streaming turn that changes nothing about its links keeps
 *  the same row and its card doesn't draw again. */
const joinedStarts = new WeakMap<NativeChatMessage, { key: string; row: NativeChatMessage }>()

function joinedStart(row: NativeChatMessage, items: BotItemNoteItem[]): NativeChatMessage {
  const key = JSON.stringify(items)
  const last = joinedStarts.get(row)
  if (last?.key === key) {
    return last.row
  }
  const joined = { ...row, agentStartItems: items }
  joinedStarts.set(row, { key, row: joined })
  return joined
}

/** Each item a note links to `ref` once, as of its last entry. */
function linkedItems(note: BotItemNoteView, ref: string): BotItemNoteItem[] {
  const items = new Map<string, BotItemNoteItem>()
  for (const entry of note.entries) {
    if (entry.event === 'linked' && entry.refs.includes(ref)) {
      const { uid, number, title, status } = entry
      items.set(uid, { uid, number, title, status })
    }
  }
  return [...items.values()]
}

function foldOwnerMoves(messages: readonly NativeChatMessage[], out: NativeChatMessage[]): void {
  let lead = -1
  for (let index = 0; index < out.length; index++) {
    const message = out[index]!
    const uid = ownerMoveOf(message)
    const leader = lead >= 0 ? out[lead]! : null
    if (uid !== null && leader && ownerMoveOf(messages[lead]!) === uid && leader.botItemNote) {
      const { run = [{ ...messages[lead]!.botItemNote! }], ...note } = leader.botItemNote
      out[lead] = { ...leader, botItemNote: { ...note, run: [...run, message.botItemNote!] } }
      out[index] = hidden(message)
      continue
    }
    if (uid !== null) {
      lead = index
    } else if (!rowDrawsNothing(message)) {
      lead = -1
    }
  }
}

/** Tool calls and reasoning between two notes keep them one row; prose, a person or another card don't. */
function breaksRun(message: NativeChatMessage): boolean {
  return (
    message.role === 'user' || isNativeChatOrcaCard(message) || nativeChatRowRendersProse(message)
  )
}

function foldBotTurnNotes(
  out: NativeChatMessage[],
  turnKeys: readonly (string | undefined)[]
): void {
  let lead = -1
  for (let index = 0; index < out.length; index++) {
    const message = out[index]!
    const turn = turnKeys[index]
    const note = message.botItemNote
    if (note?.by === 'bot' && turn !== undefined) {
      const leader = lead >= 0 ? out[lead]! : null
      if (leader?.botItemNote && turnKeys[lead] === turn) {
        const entries = [...leader.botItemNote.entries, ...note.entries]
        const at = message.timestamp ?? leader.botItemNote.at
        const position = message.journalPosition ?? leader.botItemNote.position
        out[lead] = {
          ...leader,
          botItemNote: {
            ...leader.botItemNote,
            entries,
            ...(at != null ? { at } : {}),
            ...(position ? { position } : {})
          }
        }
        out[index] = hidden(message)
      } else {
        lead = index
      }
    } else if (
      lead >= 0 &&
      !rowDrawsNothing(message) &&
      (turn !== turnKeys[lead] || breaksRun(message))
    ) {
      lead = -1
    }
  }
}
