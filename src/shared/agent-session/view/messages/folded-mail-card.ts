import { parseWorkerMailPayload, type WorkerMailCompletion } from './worker-mail-completion'
import type {
  AgentMessageSender,
  AgentMessageSource,
  OrchestrationMailMessage
} from '../../journal/agent-session-message-source'
import type { NativeChatBlock, NativeChatMessage } from '../../../native-chat/native-chat-types'
import { parseOrcaSessionAddress } from '../../identity/orca-session-address'
import { isTerminalHandle } from '../../../terminal/terminal-handle-prefix'
import { BOT_ITEM_MAIL_SENDER } from '../../../bots/bot-item-mail-sender'
import { BACKGROUND_WAKE_SENDER } from '../../../orchestration/mailbox/background-wake-sender'
import { collapseRepeatedReplyPrefixes } from '../../../orchestration/mailbox/reply-subject'
import { agentMessageSavedKind } from './agent-message-presentation'
import { mailPayloadDisplayText } from './mail-payload-display-text'

export const FOLDED_MAIL_ICON_LIMIT = 5

const SUBJECT_PREFIX = 'Subject: '
const BANNER_TYPE_RE = /\(([a-z_]+)\) ────$/
const SYSTEM_SENDERS = new Set<string>([BOT_ITEM_MAIL_SENDER, BACKGROUND_WAKE_SENDER])

const TYPE_LABELS: Readonly<Record<string, string>> = {
  worker_done: 'done',
  merge_ready: 'merge ready',
  decision_gate: 'decision'
}

export type FoldedMailItem = Readonly<{
  messageId: string
  from: string
  sender: AgentMessageSender
  type: string | null
  typeLabel: string | null
  completion?: WorkerMailCompletion
  subject: string
  body: string
}>

export type FoldedMailCardModel = Readonly<{
  messageCount: number
  senders: readonly AgentMessageSender[]
  shownSenders: readonly AgentMessageSender[]
  overflowSenderCount: number
  singleSender: boolean
  firstSubject: string
  moreMessageCount: number
  hasSubjects: boolean
  items: readonly FoldedMailItem[]
}>

/** A self-named script sender (e.g. `qa-gate`) has no agent/bot/session identity and uses a plain
 *  address rather than an Orca-minted handle. */
export function isSelfNamedScriptSender(sender: AgentMessageSender | undefined): boolean {
  if (!sender || sender.bot || sender.host || agentMessageSavedKind(sender)) {
    return false
  }
  if (sender.party.orcaSessionId) {
    return false
  }
  const address = sender.party.address.trim()
  if (!address || SYSTEM_SENDERS.has(address)) {
    return false
  }
  if (
    isTerminalHandle(address) ||
    address.startsWith('dispatch:') ||
    address.startsWith('run:') ||
    parseOrcaSessionAddress(address) !== null
  ) {
    return false
  }
  return true
}

/** Resolved display name for a folded-mail sender; self-named scripts keep their handle over "an agent". */
export function foldedMailSenderLabel(
  sender: AgentMessageSender | undefined,
  resolvedName: string | null,
  fallback: string
): string {
  if (resolvedName?.trim()) {
    return resolvedName
  }
  if (sender && isSelfNamedScriptSender(sender)) {
    return sender.party.address.trim()
  }
  return fallback
}

function sliceRange(
  text: string,
  range: readonly [number, number] | undefined,
  limit: number,
  shortened: boolean
): string | null {
  if (!range) {
    return null
  }
  const [start, end] = range
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start ||
    (!shortened && end > limit)
  ) {
    return null
  }
  if (start >= limit) {
    return ''
  }
  return text.slice(start, Math.min(end, limit))
}

function extractMessageType(text: string, subjectStart: number): string | null {
  const prefixStart = subjectStart - SUBJECT_PREFIX.length
  if (prefixStart < 1 || !text.startsWith(SUBJECT_PREFIX, prefixStart)) {
    return null
  }
  const newlineBeforeSubject = prefixStart - 1
  if (text[newlineBeforeSubject] !== '\n') {
    return null
  }
  const prevNewline = text.lastIndexOf('\n', newlineBeforeSubject - 1)
  const headerLine = text.slice(prevNewline + 1, newlineBeforeSubject)
  const match = BANNER_TYPE_RE.exec(headerLine)
  return match?.[1] ?? null
}

export function singleWorkerMailCompletion(
  message: Pick<NativeChatMessage, 'blocks' | 'from' | 'shortened'>
): WorkerMailCompletion | undefined {
  const notice = message.from?.orchestration
  const block = message.blocks.length === 1 ? message.blocks[0] : undefined
  const member =
    notice?.message === 'mail-notice' && notice.messages.length === 1
      ? notice.messages[0]
      : undefined
  return member && block?.type === 'text'
    ? extractMailItemFields(block.text, member, message.shortened === true).completion
    : undefined
}

/** A standalone, successful completion notice that a worker row can display in full. */
export function successfulWorkerMailReport(
  blocks: readonly NativeChatBlock[],
  from: AgentMessageSource,
  shortened: boolean
): {
  dispatchId: string
  taskId: string
  runId: string
  from: string
  subject: string
  text: string
} | null {
  const notice = from.orchestration
  const block = blocks[0]
  if (
    shortened ||
    notice?.message !== 'mail-notice' ||
    notice.messages.length !== 1 ||
    blocks.length !== 1 ||
    block?.type !== 'text'
  ) {
    return null
  }
  const mail = notice.messages[0]!
  const content = mail.content
  const text = block.text
  if (!content) {
    return null
  }
  const type = extractMessageType(text, content.subject[0])
  const subject = sliceRange(text, content.subject, text.length, false)
  const body = sliceRange(text, content.body, text.length, false)
  const payload = sliceRange(text, content.payload, text.length, false)
  const completion = parseWorkerMailPayload(type, payload, mail, true)
  if (subject && body && completion?.outcome === 'succeeded') {
    const { dispatchId, taskId, runId, from: sender } = completion
    return { dispatchId, taskId, runId, from: sender, subject, text: body }
  }
  return null
}

function formatMessageTypeLabel(type: string | null): string | null {
  if (!type) {
    return null
  }
  return TYPE_LABELS[type] ?? type.replace(/_/g, ' ')
}

function extractMailItemFields(
  text: string | null,
  member: OrchestrationMailMessage,
  shortened: boolean
): { type: string | null; subject: string; body: string; completion?: WorkerMailCompletion } {
  if (!text || !member.content) {
    return { type: null, subject: '', body: '' }
  }
  const limit = shortened && text.endsWith('…') ? text.length - 1 : text.length
  const rawSubject = sliceRange(text, member.content.subject, limit, shortened)
  const subject = rawSubject ? collapseRepeatedReplyPrefixes(rawSubject).trim() : ''
  const type = rawSubject !== null ? extractMessageType(text, member.content.subject[0]) : null
  const bodyParts: string[] = []
  const rawBody = sliceRange(text, member.content.body, limit, shortened)
  if (rawBody?.trim()) {
    bodyParts.push(rawBody)
  }
  const rawPayload = sliceRange(text, member.content.payload, limit, shortened)
  const payload = rawPayload?.trim() ? mailPayloadDisplayText(rawPayload) : null
  if (payload) {
    bodyParts.push(payload)
  }
  return {
    type,
    subject,
    body: bodyParts.join('\n\n'),
    completion: parseWorkerMailPayload(type, rawPayload, member)
  }
}

function fallbackSender(address: string): AgentMessageSender {
  return {
    party: {
      address,
      terminalHandle: null,
      orcaSessionId: parseOrcaSessionAddress(address)
    },
    name: null
  }
}

/** Derives the folded-mail card view model when an agent message carries more than one orchestration
 *  message. Returns null for single-message mail, tasks, and starts. */
export function foldedMailCard(
  blocks: readonly NativeChatBlock[],
  from: AgentMessageSource,
  shortened = false
): FoldedMailCardModel | null {
  if (from.orchestration?.message !== 'mail-notice') {
    return null
  }
  const mail = from.orchestration.messages
  if (mail.length <= 1) {
    return null
  }
  const rawText = blocks.length === 1 && blocks[0]?.type === 'text' ? blocks[0].text : null
  const senderByAddress = new Map<string, AgentMessageSender>()
  for (const sender of from.senders) {
    if (!senderByAddress.has(sender.party.address)) {
      senderByAddress.set(sender.party.address, sender)
    }
  }
  const distinctSenders: AgentMessageSender[] = []
  const seenAddresses = new Set<string>()
  const items: FoldedMailItem[] = mail.map((member) => {
    const sender = senderByAddress.get(member.from) ?? fallbackSender(member.from)
    if (!seenAddresses.has(member.from)) {
      seenAddresses.add(member.from)
      distinctSenders.push(sender)
    }
    const fields = extractMailItemFields(rawText, member, shortened)
    return {
      messageId: member.messageId,
      from: member.from,
      sender,
      type: fields.type,
      typeLabel: formatMessageTypeLabel(fields.type),
      subject: fields.subject,
      body: fields.body,
      ...(fields.completion ? { completion: fields.completion } : {})
    }
  })
  const shownSenders = distinctSenders.slice(0, FOLDED_MAIL_ICON_LIMIT)
  const overflowSenderCount = Math.max(0, distinctSenders.length - FOLDED_MAIL_ICON_LIMIT)
  const singleSender = distinctSenders.length === 1
  const firstSubject = items[0]?.subject ?? ''
  return {
    messageCount: items.length,
    senders: distinctSenders,
    shownSenders,
    overflowSenderCount,
    singleSender,
    firstSubject,
    moreMessageCount: Math.max(0, items.length - 1),
    hasSubjects: items.some((item) => item.subject.length > 0),
    items
  }
}
