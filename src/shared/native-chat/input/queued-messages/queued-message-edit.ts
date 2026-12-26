import { nativeChatAttachmentSpans } from '../../attachments/native-chat-text-attachment-references'
import type {
  AgentJournalMessageItem,
  AgentJournalSkillRef,
  AgentJournalSubmission
} from '../../../agent-session/journal/agent-session-journal-types'
import type { AgentSessionQueuedMessage } from '../../../agent-session/requests/agent-session-queued-message-wire'
import {
  agentSessionDraftText,
  pickedSkillsInText,
  structuredAgentSessionSendBody,
  agentSessionSendBodyFingerprint
} from '../../../agent-session/requests/structured-agent-session-send-mutation'
import {
  MAX_SKILL_REFS,
  MAX_BLOCKS,
  MAX_PROMPT_BYTES
} from '../../../rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { readAutomationRunMessage } from '../../../automations/automation-run-message'
import { readTookOverNotice } from '../../took-over-notice'
import { sentImagePromptMarkers } from '../../transcript/images/native-chat-sent-image-prompt-markers'

export type QueuedMessageImageBlock = Extract<
  AgentJournalMessageItem['blocks'][number],
  { type: 'image-ref' }
>

/** What Save writes: the text, and when `images` is given, the complete ordered image set. */
export type QueuedMessageEdit = {
  text: string
  images?: readonly QueuedMessageImageBlock[]
  /** Present means complete replacement, including an empty set; omitted preserves legacy editing. */
  skills?: readonly AgentJournalSkillRef[]
}

export type QueuedMessageEditResult =
  | { ok: true; body: AgentJournalMessageItem }
  | { ok: false; reason: 'not-editable' | 'empty' | 'too-large' | 'too-many-blocks' }

export const ORCA_SENDER = 'Orca'
export const ORCA_SENDS: ReadonlySet<unknown> = new Set([
  'bot-created',
  'card-answer',
  'took-over',
  'automation-run'
])

/** What a card shows for a send of Orca's, never its internal text; undefined for any other. */
export function orcaSendText(body: AgentJournalMessageItem): string | undefined {
  if (!ORCA_SENDS.has(body.origin)) {
    return undefined
  }
  if (body.origin === 'automation-run') {
    return readAutomationRunMessage(body.automationRun)?.automation.name ?? ''
  }
  return (body.origin === 'took-over' && readTookOverNotice(body.tookOver)?.workspace) || ''
}

/** Clear all takes the person's cards and automation runs, never another agent's or Orca's own. */
export function clearAllTakes(card: { hold: string; from?: unknown; orca?: unknown }): boolean {
  const orcas = card.orca !== undefined && card.orca !== 'automation-run'
  return card.hold !== 'sending' && !card.from && !orcas
}

/** The text an in-place edit starts from, or null when the card is not editable: a command is
 *  not a draft, and a block this edit cannot carry over unchanged refuses rather than drops. */
export function queuedMessageEditableText(body: AgentJournalMessageItem): string | null {
  // Orca's sends, an automation's run included, are not the person's words.
  if (
    body.command ||
    ORCA_SENDS.has(body.origin) ||
    body.blocks.some((b) => b.type !== 'text' && b.type !== 'image-ref')
  ) {
    return null
  }
  return agentSessionDraftText(body)
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length
}

function imageBlocks(body: AgentJournalMessageItem): QueuedMessageImageBlock[] {
  return body.blocks.filter((block): block is QueuedMessageImageBlock => block.type === 'image-ref')
}

function sameImages(
  a: readonly QueuedMessageImageBlock[],
  b: readonly QueuedMessageImageBlock[]
): boolean {
  return (
    a.length === b.length &&
    a.every((x, i) => x.path === b[i]?.path && x.url === b[i]?.url && x.alt === b[i]?.alt)
  )
}

/** The card's image blocks an edit starts from, each with a chip id that survives removals. */
export function queuedEditKeptImages(
  body: AgentJournalMessageItem
): { id: string; block: QueuedMessageImageBlock }[] {
  return body.blocks.flatMap((block, index) =>
    block.type === 'image-ref' ? [{ id: `kept-${index}`, block }] : []
  )
}

/** Each reference in `text` to an image of `from`, with what it reads as once only `to` is left. */
function keptImageMarkers(
  text: string,
  from: readonly string[],
  to: readonly string[]
): { start: number; end: number; written: string }[] {
  return sentImagePromptMarkers(text).flatMap(({ number, start, end }) => {
    if (number < 1 || number > from.length) {
      return []
    }
    const at = to.indexOf(from[number - 1])
    return at === -1
      ? // A removed reference takes the space after it along.
        [{ start, end: text[end] === ' ' ? end + 1 : end, written: '' }]
      : [{ start, end, written: `[Image #${at + 1}]` }]
  })
}

/** Markers follow the complete image order; references to removed images go with their chips. */
export function queuedEditTextForKeptImages(
  text: string,
  from: readonly string[],
  to: readonly string[]
): string {
  let out = ''
  let last = 0
  for (const { start, end, written } of keptImageMarkers(text, from, to)) {
    out += text.slice(last, start) + written
    last = end
  }
  return out + text.slice(last)
}

/** Where `offset` in `text` lands in `queuedEditTextForKeptImages`'s result. */
export function queuedEditOffsetForKeptImages(
  text: string,
  offset: number,
  from: readonly string[],
  to: readonly string[]
): number {
  let moved = offset
  for (const { start, end, written } of keptImageMarkers(text, from, to)) {
    if (start < offset) {
      moved += Math.min(written.length, offset - start) - (Math.min(end, offset) - start)
    }
  }
  return moved
}

/** The edited body; sender, kind and send mode stay. Without `images` the text replaces the
 *  first text block in place and attachments stay; with them the blocks are rebuilt in a fresh
 *  send's order (text, then images), within the limits `SendBody` enforces. */
export function queuedMessageWithEdit(
  body: AgentJournalMessageItem,
  edit: QueuedMessageEdit
): QueuedMessageEditResult {
  const { text, images } = edit
  const skills =
    edit.skills === undefined ? undefined : pickedSkillsInText(text, edit.skills, ['$', '/'])
  const editable = queuedMessageEditableText(body)
  if (editable === null) {
    return { ok: false, reason: 'not-editable' }
  }
  if (byteLength(text) > MAX_PROMPT_BYTES || (skills?.length ?? 0) > MAX_SKILL_REFS) {
    return { ok: false, reason: 'too-large' }
  }
  if (!text.trim() && (images ? images.length === 0 : imageBlocks(body).length === 0)) {
    return { ok: false, reason: 'empty' }
  }
  // Unchanged text and images keep their blocks, so a Save that changes nothing is a no-op.
  if (
    text === editable &&
    (!images || sameImages(images, imageBlocks(body))) &&
    (skills === undefined || JSON.stringify(skills) === JSON.stringify(body.skills ?? []))
  ) {
    return { ok: true, body }
  }
  // Plain-text edits cannot retain which occurrence owned a picked file. Edited text is the
  // person's own, no longer the labelled message Orca delivered.
  const {
    skills: _pickedSkills,
    origin: _delivered,
    asker: _asker,
    connectorConversation: _conversation,
    leaveEligible: _leaveEligible,
    memorySource: _run,
    triggeredBy: _trigger,
    quoted: _quoted,
    ...withoutSkills
  } = body
  const plainBody = { ...withoutSkills, ...(skills?.length ? { skills } : {}) }
  const audioPaths = body.blocks.flatMap((block) =>
    block.type === 'text' && block.audioPath ? [block.audioPath] : []
  )
  if (images || audioPaths.length) {
    // A plain-text edit cannot disambiguate repeated copies of one attachment.
    const selected = new Set(audioPaths)
    const unique = (value: string) => {
      const spans = nativeChatAttachmentSpans(value, (path) => selected.has(path))
      const counts = new Map<string, number>()
      for (const { path } of spans) {
        counts.set(path, (counts.get(path) ?? 0) + 1)
      }
      return spans.filter(({ path }) => counts.get(path) === 1)
    }
    const original = new Set(unique(editable).map(({ path }) => path))
    const audioRefs = unique(text).filter(({ path }) => original.has(path))
    const blocks: AgentJournalMessageItem['blocks'] = [
      ...structuredAgentSessionSendBody(text, [], [], audioRefs).blocks,
      ...(images ?? imageBlocks(body))
    ]
    if (blocks.length > MAX_BLOCKS) {
      return { ok: false, reason: 'too-many-blocks' }
    }
    if (byteLength(JSON.stringify(blocks)) > MAX_PROMPT_BYTES) {
      return { ok: false, reason: 'too-large' }
    }
    return { ok: true, body: { ...plainBody, blocks } }
  }
  const blocks: AgentJournalMessageItem['blocks'] = []
  let placed = false
  for (const block of body.blocks) {
    if (block.type !== 'text') {
      blocks.push(block)
    } else if (!placed) {
      blocks.push({ type: 'text', text })
      placed = true
    }
  }
  if (!placed) {
    blocks.unshift({ type: 'text', text })
  }
  return { ok: true, body: { ...plainBody, blocks } }
}

/** A question or approval holds the chat box's place, so the text there is out of sight until then. */
export const QUEUED_EDIT_NOTICE_COPY = {
  editChanged: 'This message changed while you were editing. Your edit is in the chat box.',
  editChangedPrompt:
    'This message changed while you were editing. Your edit will be in the chat box after you answer the agent.',
  editChangedNotSaved: "This message changed while you were editing. Your edit wasn't saved.",
  editGone: 'This message was already sent or removed. Your edit is in the chat box.',
  editGonePrompt:
    'This message was already sent or removed. Your edit will be in the chat box after you answer the agent.',
  editFailed: "This message can't be edited."
} as const

export type QueuedEditNotice = keyof typeof QUEUED_EDIT_NOTICE_COPY

export function queuedEditChangedNotice(handedOff: boolean, promptOpen: boolean): QueuedEditNotice {
  if (!handedOff) {
    return 'editChangedNotSaved'
  }
  return promptOpen ? 'editChangedPrompt' : 'editChanged'
}

/** Sent means handed off with this body; holds/differs describe the current card, gone its removal; null queue proves nothing. */
type QueuedEditStanding = 'sent' | 'gone' | 'holds' | 'differs'

export function queuedEditStanding(
  view: {
    messages: readonly AgentSessionQueuedMessage[] | null
    cards: readonly { messageId: string }[]
    submissions: readonly AgentJournalSubmission[]
  },
  sessionId: string,
  messageId: string,
  /** The fingerprint of the body the edit would save; null when it saves none. */
  desired: string | null
): QueuedEditStanding | null {
  if (view.messages === null) {
    return null
  }
  const listed = view.messages.find((entry) => entry.messageId === messageId)
  if (!listed || !queuedCardOnScreen(view.cards, messageId)) {
    const sent = view.submissions.some(
      (entry) => entry.queuedMessageId === messageId && entry.payloadFingerprint === desired
    )
    return desired !== null && sent ? 'sent' : 'gone'
  }
  return agentSessionSendBodyFingerprint(sessionId, listed.body) === desired ? 'holds' : 'differs'
}

export function queuedCardOnScreen(
  cards: readonly { messageId: string }[],
  messageId: string
): boolean {
  return cards.some((card) => card.messageId === messageId)
}
