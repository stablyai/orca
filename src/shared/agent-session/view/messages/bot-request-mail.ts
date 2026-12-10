// A question or handoff another bot sent through Orca, read from the mail exactly as Orca delivered
// it. The row then shows the sender's subject and body without Orca's notes to the agent; anything
// that doesn't match Orca's own format shows as it always has.
import type {
  AgentMessageSource,
  OrchestrationMailMessage
} from '../../journal/agent-session-message-source'
import type { NativeChatBlock } from '../../../native-chat/native-chat-types'
import { orchestrationMailDisplayText } from './orchestration-mail-display-text'
import { AGENT_STATUS_RULE } from '../../../orchestration/mailbox/agent-status-rule'
import { parseOrcaSessionAddress } from '../../identity/orca-session-address'

export type BotRequestMailPurpose = 'question' | 'handoff'

export type BotRequestMail = Readonly<{
  purpose: BotRequestMailPurpose
  messageId: string
  /** The mailbox Orca delivered it from, as Orca wrote it into this chat's own record. */
  mailbox: string
  /** The subject and body as the row shows them today, without the notes. */
  text: string
}>

/** What the host says of a request's message (BotRequestCardReading); both are absent from older hosts. */
export type BotRequestMailHostReading = Readonly<{
  /** True when Orca admitted this message as a bot request: it wrote the notes and the record. */
  admitted?: boolean
  /** The chat the request is now addressed to, when that is one chat. */
  chatId?: string | null
}>

/** Whether a chat showing this request may hide Orca's notes. Orca records each mail's delivery in
 *  the chat it reaches, so mail that came through a Run's mailbox counts in the chat it reached, even
 *  after the Run's coordinator changes; mail addressed to one chat counts only there. A host from
 *  before `admitted` confirms only mail still addressed to this very chat. */
export function botRequestMailShownHere(
  request: Pick<BotRequestMail, 'mailbox'>,
  reading: BotRequestMailHostReading | null | undefined,
  sessionId: string
): boolean {
  if (reading?.admitted === undefined) {
    return reading?.chatId === sessionId
  }
  const chat = parseOrcaSessionAddress(request.mailbox)
  return reading.admitted && (chat === null || chat === sessionId)
}

/** The `kind` Orca writes in a request's notes to the receiving agent (bot-request-view.ts). */
export const BOT_REQUEST_MAIL_KINDS: Readonly<Record<BotRequestMailPurpose, string>> = {
  question: 'question: answer it; the job stays theirs',
  handoff: 'handoff: the job is yours now'
}

/** Every key Orca writes in those notes for a question or handoff, and the ones it always writes. */
export const BOT_REQUEST_MAIL_NOTE_KEYS: readonly string[] = [
  'from',
  'for',
  'startedBy',
  'startedIn',
  'kind',
  'answer',
  'answerAppears',
  'ifThePostIsRefused'
]
const REQUIRED_NOTE_KEYS = ['from', 'for', 'kind', 'answer', 'answerAppears']

const HEADER_PREFIX = '──── From: '
const SUBJECT_PREFIX = 'Subject: '
const PAYLOAD_PREFIX = '[Payload: '
// Orca quotes the example body in single quotes; mail it wrote before that kept double quotes.
const REPLY_LINE =
  /^\[Reply: orca(?:-dev|-ide)? orchestration reply --id (\S+)(?: --from \S+)? --body (?:'\.\.\.'|"\.\.\.")\]$/
// Orca's closing rule under every mail.
const CLOSING_RULE = '─'.repeat(60)
// What Orca adds below that rule as it delivers the mail to a chat (structured-mail-source.ts): its
// agent-mail rule, where the chat's answer goes, or both.
const AGENT_MAIL_NOTE = `[Agent mail. ${AGENT_STATUS_RULE}]`
const PLACE_NOTE =
  /^\[Orca: (?:your final message and `orca(?:-dev|-ide)? bot reply` \(with any files\) go to [^\n]+|this mail did not come from [^\n]+, so your final message stays in Orca)\.\]$/
// Orca's notes are a few hundred characters; anything far larger is not them.
const MAX_NOTES_CHARS = 64 * 1024

const read = new WeakMap<readonly NativeChatBlock[], { key: string; mail: BotRequestMail | null }>()

/** The request, or null when the row is anything else or doesn't match Orca's format exactly. */
export function botRequestMail(
  blocks: readonly NativeChatBlock[],
  from: AgentMessageSource | undefined,
  shortened = false
): BotRequestMail | null {
  if (shortened || from?.orchestration?.message !== 'mail-notice') {
    return null
  }
  const mail = from.orchestration.messages
  const block = blocks[0]
  if (mail.length !== 1 || blocks.length !== 1 || block?.type !== 'text') {
    return null
  }
  const [member] = mail
  const key = JSON.stringify([member.messageId, member.content, from.orchestration.mailbox])
  const cached = read.get(blocks)
  if (cached?.key === key) {
    return cached.mail
  }
  const request = readBotRequestMail(block.text, member, from.orchestration.mailbox)
  read.set(blocks, { key, mail: request })
  return request
}

function readBotRequestMail(
  text: string,
  member: OrchestrationMailMessage,
  mailbox: string
): BotRequestMail | null {
  const content = member.content
  // Ranges Orca's display reads today, or nothing.
  if (!content?.payload || orchestrationMailDisplayText(text, member, false) === undefined) {
    return null
  }
  // Orca's header is the first line and the subject follows it.
  const headerEnd = text.indexOf('\n')
  if (
    !text.startsWith(HEADER_PREFIX) ||
    !text.startsWith(SUBJECT_PREFIX, headerEnd + 1) ||
    content.subject[0] !== headerEnd + 1 + SUBJECT_PREFIX.length
  ) {
    return null
  }
  // The notes are the mail's last field, as Orca wraps them: only Orca's reply line for this very
  // message, its closing rule and its delivery notes follow; the sender's subject and body come before.
  const [notesStart, notesEnd] = content.payload
  if (
    notesEnd - notesStart > MAX_NOTES_CHARS ||
    !text.startsWith(PAYLOAD_PREFIX, notesStart - PAYLOAD_PREFIX.length) ||
    !text.startsWith(']\n', notesEnd)
  ) {
    return null
  }
  const replyStart = notesEnd + 2
  const replyEnd = text.indexOf('\n', replyStart)
  const reply = replyEnd === -1 ? null : REPLY_LINE.exec(text.slice(replyStart, replyEnd))
  if (reply?.[1] !== member.messageId || !closesAsOrcaDelivers(text.slice(replyEnd + 1))) {
    return null
  }
  const notes = requestNotes(text.slice(notesStart, notesEnd))
  const purpose = notes && purposeOf(notes.kind)
  if (
    !notes ||
    !purpose ||
    !text.slice(0, headerEnd).endsWith(` (${purpose}) ────`) ||
    !notes.answer.includes(`orchestration reply --id ${member.messageId} --body `)
  ) {
    return null
  }
  const shown = orchestrationMailDisplayText(
    text,
    {
      ...member,
      content: { subject: content.subject, ...(content.body ? { body: content.body } : {}) }
    },
    false
  )
  return shown === undefined ? null : { purpose, messageId: member.messageId, mailbox, text: shown }
}

/** Orca's closing rule, then nothing or only the notes Orca adds as it delivers. */
function closesAsOrcaDelivers(end: string): boolean {
  if (end === CLOSING_RULE) {
    return true
  }
  if (!end.startsWith(`${CLOSING_RULE}\n\n`)) {
    return false
  }
  const note = end.slice(CLOSING_RULE.length + 2)
  if (note === AGENT_MAIL_NOTE) {
    return true
  }
  const place = note.startsWith(`${AGENT_MAIL_NOTE}\n`)
    ? note.slice(AGENT_MAIL_NOTE.length + 1)
    : note
  return PLACE_NOTE.test(place)
}

function requestNotes(json: string): Record<string, string> | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return null
  }
  if (!isPlainObject(parsed) || Object.keys(parsed).join() !== 'botRequest') {
    return null
  }
  const notes = parsed.botRequest
  if (!isPlainObject(notes)) {
    return null
  }
  const strings: Record<string, string> = {}
  for (const [key, value] of Object.entries(notes)) {
    if (!BOT_REQUEST_MAIL_NOTE_KEYS.includes(key) || typeof value !== 'string') {
      return null
    }
    strings[key] = value
  }
  return REQUIRED_NOTE_KEYS.every((key) => Object.hasOwn(strings, key)) ? strings : null
}

function purposeOf(kind: string | undefined): BotRequestMailPurpose | null {
  if (kind === BOT_REQUEST_MAIL_KINDS.question) {
    return 'question'
  }
  return kind === BOT_REQUEST_MAIL_KINDS.handoff ? 'handoff' : null
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
