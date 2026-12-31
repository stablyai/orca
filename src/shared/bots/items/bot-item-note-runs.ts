// How a chat draws item changes: item mail stays hidden, worker-link notes join nearby Started rows
// or stay on their own, the agent's own item status notes and asks stay, and owner/teammate comments
// and moves leave the chat.
import type { AgentJournalItemBody } from '../../agent-session/journal/agent-session-journal-types'
import { orchestrationMailNotice } from '../../agent-session/journal/agent-session-message-source'
import type { NativeChatMessage } from '../../native-chat/native-chat-types'
import { isNativeChatOrcaCard } from '../../native-chat/native-chat-orca-card'
import { nativeChatRowRendersContent } from '../../native-chat/transcript/row-content/native-chat-row-content'
import { nativeChatBotNoteAskedItems } from '../../native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { isBotItemMailSource } from './bot-item-owner'
import {
  isAgentOwnItemStatusNote,
  type BotItemNoteItem,
  type BotItemNoteView
} from './bot-item-note'

/** Item mail ids: only Orca's item code mints one, as no send, ask or reply takes a caller's message id. */
export const BOT_ITEM_MAIL_ID_PREFIX = 'msg_item_'

/** The id of the mail `bot item add --for` hands an item over with. */
export const botItemHandoffMailId = (uid: string): string =>
  `${BOT_ITEM_MAIL_ID_PREFIX}${uid.replaceAll('-', '')}`

export function isBotItemMail(message: NativeChatMessage): boolean {
  return isBotItemMailSource(message.from)
}

/** Item mail, a folded note, or a row with nothing to draw. */
export function rowDrawsNothing(message: NativeChatMessage): boolean {
  return (
    isBotItemMail(message) ||
    (!nativeChatRowRendersContent(message.blocks) && !isNativeChatOrcaCard(message))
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

function keepsNote(note: BotItemNoteView): boolean {
  return nativeChatBotNoteAskedItems(note).length > 0 || isAgentOwnItemStatusNote(note)
}

/** Same length and order as `messages`, so per-row facts (`turnKeys`) still line up. */
export function foldBotItemNotes<T extends readonly NativeChatMessage[]>(
  messages: T,
  turnKeys: readonly (string | undefined)[] = [],
  workingTurnKey?: string
): T | NativeChatMessage[] {
  if (!messages.some((message) => message.botItemNote || isBotItemMail(message))) {
    return messages
  }
  const out = messages.map((message) =>
    isBotItemMail(message) ||
    (message.botItemNote && !keepsNote(message.botItemNote) && !linkedDispatches(message))
      ? hidden(message)
      : message
  )
  joinWorkerLinksToStarts(out, turnKeys, workingTurnKey)
  return out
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

/** Join only when every Dispatch has a same-turn or nearby Started row.
 *  Only links preceding their own start can cross concurrent starts. */
function joinWorkerLinksToStarts(
  out: NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  workingTurnKey?: string
): void {
  const startsById = new Map<string, number[]>()
  out.forEach((message, index) => {
    const id = message.agentStart ? message.agentStartDispatchId : undefined
    if (id) {
      startsById.set(id, [...(startsById.get(id) ?? []), index])
    }
  })
  if (startsById.size === 0 && workingTurnKey === undefined) {
    return
  }
  const joins = new Map<number, BotItemNoteItem[]>()
  // Links are visited in order. Reuse the scan across a batch of concurrent launches.
  let launchCursor = 0
  out.forEach((message, index) => {
    const ids = linkedDispatches(message)
    if (!ids) {
      return
    }
    const turn = turnKeys[index]
    // worker-start --item can link one worker before its Started card arrives.
    if (
      turn !== undefined &&
      turn === workingTurnKey &&
      ids.length === 1 &&
      !startsById.has(ids[0]!)
    ) {
      out[index] = hidden(message)
      return
    }
    const nearby = (start: number): boolean => {
      if (turn !== undefined && turnKeys[start] === turn) {
        return true
      }
      const launching = start > index && turnKeys[start] === undefined
      const end = Math.max(start, index)
      let between = launching ? Math.max(index + 1, launchCursor) : Math.min(start, index) + 1
      for (; between < end; between++) {
        const middle = out[between]!
        const threadStart =
          middle.agentStart && middle.agentStartDispatchId && turnKeys[between] === undefined
        if (
          !(launching && threadStart) &&
          !rowDrawsNothing(middle) &&
          !(middle.botItemNote && nativeChatBotNoteAskedItems(middle.botItemNote).length === 0)
        ) {
          break
        }
      }
      if (launching) {
        launchCursor = between
      }
      return between >= end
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

/** The item events (`e41`) a chat message brought as item mail. */
export function botItemMailEvents(body: AgentJournalItemBody | undefined): string[] {
  const notice = body?.kind === 'message' ? orchestrationMailNotice(body.from) : null
  return (notice?.messages ?? []).flatMap(({ messageId }) =>
    messageId?.startsWith(BOT_ITEM_MAIL_ID_PREFIX)
      ? [messageId.slice(BOT_ITEM_MAIL_ID_PREFIX.length)]
      : []
  )
}
