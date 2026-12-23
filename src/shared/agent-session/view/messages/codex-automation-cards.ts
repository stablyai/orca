import {
  createMarkdownCodeSpanScanner,
  skipMarkdownBacktickRun
} from '../../../markdown/markdown-code-span-scanner'
import {
  createMarkdownFenceRangeCursor,
  getMarkdownFenceRanges
} from '../../../markdown/markdown-fence-scanner'
import { isRootAgentJournalItem } from '../../journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../journal/agent-session-journal-types'
import { isCodexJournalItemId, trimBlankLines } from './codex-heartbeat-display-text'

const CARD_OPEN = '\uE200genui\uE202'
const CARD_CLOSE = '\uE201'
const PENDING_CARD = `${CARD_OPEN}{"display_automation"`
const PENDING_CARD_HEAD_LENGTH = 64
// Matched, not parsed: a JSON.parse throw per malformed control stalls the main process.
const CARD_PAYLOAD = /^\s*\{\s*"display_automation"\s*:\s*\{[^]*?"automation_id"\s*:\s*"[^"]/

/** Whether an offset is inside a code fence or span; offsets must be asked in ascending order. */
function createCodeOffsetCheck(text: string): (offset: number) => boolean {
  const inFence = createMarkdownFenceRangeCursor(getMarkdownFenceRanges(text))
  const spans = createMarkdownCodeSpanScanner(text)
  let tick = text.indexOf('`')
  let spanEnd = 0
  return (offset) => {
    while (tick !== -1 && tick < offset) {
      const closed = spans.findSpanEnd(tick)
      spanEnd = closed ?? spanEnd
      tick = text.indexOf('`', closed ?? skipMarkdownBacktickRun(text, tick))
    }
    return inFence(offset) || offset < spanEnd
  }
}

/** Drop the whole line for standalone cards, but only the control for inline cards. */
function withoutCodexAutomationCards(text: string): string {
  if (!text.includes(CARD_OPEN) || !text.includes(CARD_CLOSE)) {
    return text
  }
  const inCode = createCodeOffsetCheck(text)
  const cards = /(^[ \t]+)?\uE200genui\uE202([^\uE200\uE201]*)\uE201([ \t]*(?:\r\n?|\n|$))?/gm
  return text.replace(cards, (raw, indent, payload, lineEnd, offset) => {
    if ((indent && /\t| {4}/.test(indent)) || inCode(offset) || !CARD_PAYLOAD.test(payload)) {
      return raw
    }
    const startsLine = offset === 0 || text[offset - 1] === '\n' || text[offset - 1] === '\r'
    const endsLine = lineEnd !== undefined || offset + raw.length === text.length
    return startsLine && endsLine ? '' : (indent ?? '') + (lineEnd ?? '')
  })
}

/** Holds a card still being typed at the tail; only for streaming text, as a finished reply shows it. */
export function withoutPendingCodexAutomationCard(text: string): string {
  // A held card has no line break, so earlier lines need no search.
  if (!text.includes('\uE200', text.lastIndexOf('\n') + 1)) {
    return text
  }
  const start = text.lastIndexOf('\uE200')
  const tail = text.slice(start)
  const head = tail.slice(0, PENDING_CARD_HEAD_LENGTH).replaceAll(' ', '')
  const pending =
    !/[\r\n\uE201]/.test(tail) && (head.startsWith(PENDING_CARD) || PENDING_CARD.startsWith(head))
  return pending && !createCodeOffsetCheck(text)(start) ? text.slice(0, start) : text
}

/** A root Codex reply without its automation cards; null when they were all it said. */
export function withoutCodexAutomationCardBlocks(
  item: AgentJournalRenderItem
): AgentJournalRenderItem | null {
  const { body } = item
  if (
    body.kind !== 'message' ||
    body.role !== 'assistant' ||
    !body.blocks.some((block) => block.type === 'text' && block.text.includes(CARD_OPEN)) ||
    !isRootAgentJournalItem(item) ||
    !isCodexJournalItemId(item.itemId)
  ) {
    return item
  }
  let changed = false
  const blocks = body.blocks.flatMap((block) => {
    if (block.type !== 'text' || block.presentation !== undefined) {
      return [block]
    }
    const shown = withoutCodexAutomationCards(block.text)
    if (shown === block.text) {
      return [block]
    }
    changed = true
    const text = trimBlankLines(shown)
    return text.trim() ? [{ ...block, text }] : []
  })
  if (!changed) {
    return item
  }
  return blocks.length > 0 ? { ...item, body: { ...body, blocks } } : null
}
