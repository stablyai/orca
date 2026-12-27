// Which items each turn of a bot's chat is about. Read only from what Orca records in the chat: the
// bot's item notes, item mail, and the Dispatches those notes linked.
// Words are never matched: past those records only a link to one item (`[words](item:<n>)`) counts, in
// the mail that woke the bot or else in its reply. Several links could each be the one, so none is.
import type { OrchestrationSessionWorker } from '../../../orchestration-session-workers'
import {
  orchestrationMailNotice,
  type AgentMessageSender,
  type AgentMessageSource
} from '../../../agent-session/journal/agent-session-message-source'
import { agentMessageSessionWorker } from '../../../agent-session/view/messages/agent-message-dispatch'
import { agentMailPayload } from '../../../agent-session/view/messages/folded-mail-card'
import type { BotItemStatus } from '../../../bots/items/bot-items'
import {
  botItemMailOwner,
  isBotItemMailSource,
  parseBotItemMailItems
} from '../../../bots/items/bot-item-owner'
import type { BotItemNoteView } from '../../../bots/items/bot-item-note'
import { botItemReferenceNumber } from '../../../bots/items/bot-item-references'
import type { NativeChatMessage } from '../../native-chat-types'
import { nativeChatBotNoteAskedItems } from './native-chat-bot-chat-rows'

export type NativeChatBotTurnItem = {
  uid: string
  number: number
  /** Null when only mail named the item and no loaded note says its title. */
  title: string | null
  status: BotItemStatus | null
  ownerBotId?: string
}

/** Who wrote the mail a turn answers, with that mail for opening them. */
export type NativeChatBotTurnSource = { from: AgentMessageSource; sender: AgentMessageSender }

export type NativeChatBotTurn = {
  /** The item the turn is most about first; empty when no record ties it to one. */
  items: readonly NativeChatBotTurnItem[]
  /** Each writer of the mail that alone woke a turn about no item, once, in the order they wrote. */
  sources?: readonly NativeChatBotTurnSource[]
}

const DISPATCH_REF = 'dispatch:'

type OpenTurn = {
  senders: Map<string, NativeChatBotTurnSource>
  /** The person wrote in it, so its reply is to them. */
  askedInPerson: boolean
  /** The items linked in the mail that woke it, and in what it said: the link's words by number. */
  mailLinks: Map<number, string>
  replyLinks: Map<number, string>
  /** What woke the bot, then what it asked about, then what else it touched. */
  woke: Set<string>
  asked: Set<string>
  touched: Set<string>
}

function newTurn(): OpenTurn {
  return {
    senders: new Map(),
    askedInPerson: false,
    mailLinks: new Map(),
    replyLinks: new Map(),
    woke: new Set(),
    asked: new Set(),
    touched: new Set()
  }
}

const ITEM_LINK = /\[([^\]]*)\]\((item:\d+)\)/g

function readItemLinks({ blocks }: NativeChatMessage, into: Map<number, string>): void {
  for (const block of blocks) {
    const links = block.type === 'text' ? block.text.matchAll(ITEM_LINK) : []
    for (const [, words = '', target] of links) {
      const number = botItemReferenceNumber(target)
      if (number !== null) {
        into.set(number, words)
      }
    }
  }
}

type ChatItems = {
  items: Map<string, NativeChatBotTurnItem>
  /** The items each Dispatch works on. */
  byDispatch: Map<string, Set<string>>
}

/** Read before any turn: a worker's start can be drawn just before the note that links it. */
function readChatItems(messages: readonly NativeChatMessage[]): ChatItems {
  const items: ChatItems['items'] = new Map()
  const byDispatch: ChatItems['byDispatch'] = new Map()
  for (const { botItemNote: note } of messages) {
    for (const entry of note?.entries ?? []) {
      const { uid, number, title, status } = entry
      const ownerBotId = note?.owner?.botId ?? items.get(uid)?.ownerBotId
      items.set(uid, { uid, number, title, status, ...(ownerBotId ? { ownerBotId } : {}) })
      for (const ref of entry.event === 'linked' ? entry.refs : []) {
        if (ref.startsWith(DISPATCH_REF)) {
          const id = ref.slice(DISPATCH_REF.length)
          byDispatch.set(id, (byDispatch.get(id) ?? new Set()).add(uid))
        }
      }
    }
  }
  return { items, byDispatch }
}

function readNote(note: BotItemNoteView, turn: OpenTurn): void {
  for (const { uid } of note.by === 'bot' ? note.entries : []) {
    turn.touched.add(uid)
  }
  for (const { uid } of nativeChatBotNoteAskedItems(note)) {
    turn.asked.add(uid)
  }
}

function readItemMail(message: NativeChatMessage, turn: OpenTurn, { items }: ChatItems): void {
  const ownerBotId = botItemMailOwner(message.from)?.botId
  for (const mail of orchestrationMailNotice(message.from)?.messages ?? []) {
    for (const { uid, number } of parseBotItemMailItems(agentMailPayload(message.blocks, mail))) {
      if (!items.has(uid)) {
        const owner = ownerBotId ? { ownerBotId } : {}
        items.set(uid, { uid, number, title: null, status: null, ...owner })
      }
      turn.woke.add(uid)
    }
  }
}

function readAgentMail(
  message: NativeChatMessage,
  from: AgentMessageSource,
  turn: OpenTurn,
  dispatchId: string | undefined,
  { byDispatch }: ChatItems
): void {
  for (const uid of (dispatchId && byDispatch.get(dispatchId)) || []) {
    turn.woke.add(uid)
  }
  for (const sender of from.senders) {
    // Orca's own notices come from no chat.
    if (!sender.party.address.startsWith('orca:') && !turn.senders.has(sender.party.address)) {
      turn.senders.set(sender.party.address, { from, sender })
    }
  }
  // Another computer numbers its items itself.
  if (from.senders.every(({ host }) => host === undefined)) {
    readItemLinks(message, turn.mailLinks)
  }
}

function linkedItem(turn: OpenTurn, { items }: ChatItems): string | null {
  const [link] = [turn.mailLinks, turn.replyLinks].find(({ size }) => size === 1) ?? []
  if (!link) {
    return null
  }
  const [number, words] = link
  const uid = [...items.values()].find((item) => item.number === number)?.uid ?? String(number)
  if (!items.has(uid)) {
    items.set(uid, { uid, number, title: words || null, status: null })
  }
  return uid
}

/** Each turn that is about an item, or that answers another chat's mail, by turn key. */
export function nativeChatBotTurns(
  messages: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  workers: readonly OrchestrationSessionWorker[]
): ReadonlyMap<string, NativeChatBotTurn> {
  const chatItems = readChatItems(messages)
  const turns = new Map<string, OpenTurn>()
  for (const [index, message] of messages.entries()) {
    const key = turnKeys[index]
    if (key === undefined) {
      continue
    }
    const turn = turns.get(key) ?? newTurn()
    turns.set(key, turn)
    if (message.botItemNote) {
      readNote(message.botItemNote, turn)
    } else if (message.agentStart && message.agentStartDispatchId) {
      for (const uid of chatItems.byDispatch.get(message.agentStartDispatchId) ?? []) {
        turn.touched.add(uid)
      }
    } else if (isBotItemMailSource(message.from)) {
      readItemMail(message, turn, chatItems)
    } else if (message.from) {
      const dispatchId = agentMessageSessionWorker(message, workers)?.dispatchId
      readAgentMail(message, message.from, turn, dispatchId, chatItems)
    } else if (message.role === 'assistant') {
      readItemLinks(message, turn.replyLinks)
    } else if (message.role === 'user') {
      turn.askedInPerson = true
    }
  }

  const read = new Map<string, NativeChatBotTurn>()
  for (const [key, turn] of turns) {
    const uids = new Set([...turn.woke, ...turn.asked, ...turn.touched])
    const linked = uids.size === 0 ? linkedItem(turn, chatItems) : null
    if (linked !== null) {
      uids.add(linked)
    }
    const sources = uids.size === 0 && !turn.askedInPerson ? [...turn.senders.values()] : []
    if (uids.size > 0 || sources.length > 0) {
      read.set(key, {
        items: [...uids].flatMap((uid) => chatItems.items.get(uid) ?? []),
        ...(sources.length > 0 ? { sources } : {})
      })
    }
  }
  return read
}
