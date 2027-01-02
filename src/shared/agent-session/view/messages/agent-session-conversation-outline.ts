// Project every human-authored journal user row, including unloaded pages, with the transcript projection so rail identity, order and preview cannot disagree.

import type { AgentJournalCursor } from '../../journal/agent-session-journal-identity'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../journal/agent-session-journal-types'
import type { NativeChatBlock, NativeChatMessage } from '../../../native-chat/native-chat-types'
import {
  deriveNativeChatRowContent,
  nativeChatRowRendersContent
} from '../../../native-chat/transcript/row-content/native-chat-row-content'
import { withoutSentImagePromptMarkers } from '../../../native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { isExactQuietMarker } from '../../../bot-quiet-result'
import { isNativeChatDirectiveLine } from '../../../native-chat/visuals/native-chat-visual-directive'
import { iterateProcessOutputLines } from '../../../process-observation/process-output-field-scanner'
import { createMarkdownFenceTracker } from '../../../markdown/markdown-fence-scanner'
import { stripInlineMarkdown } from '../../../markdown/markdown-plain-inline'
import { isTableDelimiter, splitTableCells } from '../../../markdown/markdown-plain-text'
import { agentJournalSubmissionKey } from '../../journal/agent-session-journal-item-key'
import { dispatchWasWithdrawn } from '../../requests/structured-agent-session-dispatch-rejection'
import { projectStructuredAgentSessionMessages } from '../structured-agent-session-message-projection'
import { projectNativeChatTranscriptMessages } from '../../../native-chat/transcript/native-chat-transcript-projection'
import { nativeChatTurnMembership } from '../../../native-chat/transcript/turns/native-chat-turn-membership'

/** Cap previews on the host because the rail hides prose beyond two lines. */
export const AGENT_SESSION_OUTLINE_PREVIEW_MAX_CHARS = 200

export type AgentSessionConversationOutlineEntry = {
  itemId: string
  /** Transcript time, absent on older hosts. */
  timestamp?: number | null
  /** Creation sequence, so a client can tell which entries its loaded window already covers. */
  sequence: number
  /** Collapsed prose capped for preview; empty for images-only messages or when omitted to fit the reply. */
  preview: string
  imageCount: number
  /** The opening message of this steer's running turn; absent on older hosts. */
  turnKey?: string
  /** Reply prose; absent for no reply, an older host or omission to fit the reply. */
  reply?: string
}

export type AgentSessionConversationOutline = {
  sessionId: string
  /** Absent on older hosts whose outlines can include agent-authored turn inputs. */
  humanMessagesOnly?: true
  /** Journal position the outline is current through: every human-authored message created
   *  at or before `cursor.sequence` is listed, unless `omittedEntries` says otherwise. */
  cursor: AgentJournalCursor
  entries: AgentSessionConversationOutlineEntry[]
  /** Oldest entries left out because the whole list could not fit one reply. */
  omittedEntries: number
}

/** The rail's one rule for loaded and older rows: only what a person wrote, never an agent's mail,
 *  Orca's own turn or an automation's run. */
export function isPersonWrittenNativeChatMessage(
  message: Pick<NativeChatMessage, 'role' | 'orcaNotice' | 'from' | 'automationRun'>
): boolean {
  return (
    message.role === 'user' &&
    message.orcaNotice === undefined &&
    message.from === undefined &&
    message.automationRun === undefined
  )
}

export type NativeChatUserMessagePreview = { text: string; imageCount: number }

const previews = new WeakMap<readonly NativeChatBlock[], NativeChatUserMessagePreview>()

/** Share preview formatting between loaded transcript rows and outline entries. */
export function nativeChatUserMessagePreview(
  message: Pick<NativeChatMessage, 'role' | 'blocks'>
): NativeChatUserMessagePreview {
  const cached = previews.get(message.blocks)
  if (cached) {
    return cached
  }
  const content = deriveNativeChatRowContent(withoutSentImagePromptMarkers(message))
  const preview = {
    text: content.markdown.replace(/\s+/g, ' ').trim(),
    imageCount: content.prose.filter((block) => block.type === 'image-ref').length
  }
  previews.set(message.blocks, preview)
  return preview
}

const replies = new WeakMap<readonly NativeChatBlock[], string>()

// Far past the preview cap, so a link's address or a wrapped mark's closer is still read.
const REPLY_SCAN_MAX_CHARS = 4_000

const BLOCK_START = /^(?:>|(?:#{1,6}|[-*+]|\d+[.)])\s)/

const tableCells = (row: string): string[] =>
  splitTableCells(row.slice(0, REPLY_SCAN_MAX_CHARS)).map((cell) => cell.replace(/\\\|/g, '|'))

/** An assistant message as preview prose: fenced code, directive lines, rules, table pipes and
 *  markdown markers dropped, cut to the preview cap; empty for only the quiet marker. */
export function assistantReplyProse(blocks: readonly NativeChatBlock[]): string {
  const cached = replies.get(blocks)
  if (cached !== undefined) {
    return cached
  }
  const { markdown } = deriveNativeChatRowContent(blocks)
  if (isExactQuietMarker(markdown)) {
    return ''
  }
  const paragraphs: string[] = []
  let inParagraph = false
  let previous = ''
  let previousPrefix = ''
  // What a table's lines start with (such as a quote mark), while inside one.
  let tablePrefix: string | undefined
  let length = 0
  const fences = createMarkdownFenceTracker()
  // Lazily, stopping at the limit: a reply can be many thousands of lines.
  for (const raw of iterateProcessOutputLines(markdown)) {
    const line = raw.trim()
    const continues = inParagraph
    inParagraph = false
    const above = previous
    const abovePrefix = previousPrefix
    previous = ''
    const openTable = tablePrefix
    tablePrefix = undefined
    if (fences.consume(line) || fences.insideFence) {
      continue
    }
    if (isNativeChatDirectiveLine(raw)) {
      continue
    }
    const text = line.replace(/^(?:[#>]+|(?:[-*+]|\d+[.)])(?:\s+\[[ xX]\](?=\s))?)\s+/, '')
    const prefix = line.slice(0, line.length - text.length).trimEnd()
    // A quoted list item or heading starts its own block, so it is no part of a table.
    const startsBlock = BLOCK_START.test(text)
    previous = startsBlock ? '' : text
    previousPrefix = prefix
    // Both lines sit in the same quote, or the delimiter is indented under a list item.
    const sameBlock =
      prefix === abovePrefix
        ? /^>*$/.test(prefix)
        : prefix === '' && /^\s/.test(raw) && !/^[#>]/.test(abovePrefix)
    if (
      sameBlock &&
      above.includes('|') &&
      isTableDelimiter(text) &&
      splitTableCells(above).length === splitTableCells(text).length
    ) {
      tablePrefix = prefix
      if (continues) {
        // Only now is the line above known to be a header, not prose with pipes.
        paragraphs.push(paragraphs.pop()!.slice(0, -above.length), ...tableCells(above))
      }
      continue
    }
    // A blank line, a rule or another block ends the table.
    if (prefix === openTable && !startsBlock && /[|\p{L}\p{N}]/u.test(text)) {
      tablePrefix = prefix
    }
    if (!/[\p{L}\p{N}]/u.test(text)) {
      continue
    }
    if (tablePrefix !== undefined) {
      paragraphs.push(...tableCells(text))
    } else {
      // Bold can wrap onto the next line, so a paragraph is cleaned as a whole.
      paragraphs.push(continues && text === line ? `${paragraphs.pop()}\n${text}` : text)
      inParagraph = true
    }
    length += text.length
    if (length > REPLY_SCAN_MAX_CHARS) {
      break
    }
  }
  const prose = truncateOutlinePreview(
    paragraphs
      .map((text) => stripInlineMarkdown(text.slice(0, REPLY_SCAN_MAX_CHARS)))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim(),
    AGENT_SESSION_OUTLINE_PREVIEW_MAX_CHARS
  )
  replies.set(blocks, prose)
  return prose
}

/** Last assistant prose per transcript turn. Use nativeChatTurnMembership turnKeys so steers/queued prompts cannot truncate a reply; only limits the read to one turn. */
export function nativeChatTurnReplyPreviews(
  messages: readonly Pick<NativeChatMessage, 'role' | 'blocks'>[],
  turnKeys: readonly (string | undefined)[],
  only?: string
): Map<string, string> {
  const replies = new Map<string, string>()
  // Newest first, so a long agentic turn reads one message, not every aside before it.
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const turnKey = turnKeys[index]
    if (
      turnKey === undefined ||
      (only !== undefined && turnKey !== only) ||
      messages[index].role !== 'assistant' ||
      replies.has(turnKey)
    ) {
      continue
    }
    const prose = assistantReplyProse(messages[index].blocks)
    if (prose.length > 0) {
      replies.set(turnKey, prose)
      if (only !== undefined) {
        break
      }
    }
  }
  return replies
}

/** Cuts on a code-point boundary so a clipped emoji never leaves a lone surrogate. */
export function truncateOutlinePreview(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text
  }
  const last = text.charCodeAt(maxChars - 1)
  const end = last >= 0xd800 && last <= 0xdbff ? maxChars - 1 : maxChars
  return text.slice(0, end).trimEnd()
}

/** Project the whole journal: neighbours decide whether a user row survives, and journal position sets its order. Leave previews uncut for the reply bound. */
export function projectAgentSessionConversationOutline(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[],
  readReplies: (
    messages: readonly NativeChatMessage[],
    turnKeys: readonly (string | undefined)[]
  ) => ReadonlyMap<string, string> = nativeChatTurnReplyPreviews,
  facts?: {
    projectItems: (items: readonly AgentJournalRenderItem[]) => NativeChatMessage[]
    userPreview: (message: NativeChatMessage) => NativeChatUserMessagePreview
  }
): AgentSessionConversationOutlineEntry[] {
  const sequences = new Map<string, number>()
  for (const item of items) {
    if (item.body.kind === 'message' && item.body.role === 'user') {
      sequences.set(item.itemId, item.sequence)
    }
  }
  // Served to clients of every version, so a send a Stop took back stays out, as it always was.
  const stopped = new Set(
    submissions
      .filter((submission) => dispatchWasWithdrawn(submission))
      .map((submission) => agentJournalSubmissionKey(submission.clientMessageId))
  )
  const entries: AgentSessionConversationOutlineEntry[] = []
  const transcript = projectNativeChatTranscriptMessages(
    // Unchanged on the wire: a not-sent row ticks only once a desktop loads its page.
    projectStructuredAgentSessionMessages(items, [], submissions, facts?.projectItems).filter(
      (message) => !message.unsent
    )
  )
  const { turnKeys } = nativeChatTurnMembership(transcript, { items, submissions })
  const replies = readReplies(transcript, turnKeys)
  for (const [index, message] of transcript.entries()) {
    const sequence = sequences.get(message.id)
    if (
      sequence === undefined ||
      stopped.has(message.id) ||
      !isPersonWrittenNativeChatMessage(message) ||
      !nativeChatRowRendersContent(message.blocks)
    ) {
      continue
    }
    const preview = facts?.userPreview(message) ?? nativeChatUserMessagePreview(message)
    const turnKey = turnKeys[index]
    const reply = turnKey === undefined ? undefined : replies.get(turnKey)
    entries.push({
      itemId: message.id,
      timestamp: message.timestamp,
      sequence,
      preview: preview.text,
      imageCount: preview.imageCount,
      ...(turnKey === undefined || turnKey === message.id ? {} : { turnKey }),
      ...(reply === undefined ? {} : { reply })
    })
  }
  return entries
}
