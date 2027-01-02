import {
  createMarkdownCodeSpanScanner,
  skipMarkdownBacktickRun
} from '../../../markdown/markdown-code-span-scanner'
import {
  createMarkdownFenceRangeCursor,
  getMarkdownFenceRanges
} from '../../../markdown/markdown-fence-scanner'
import { createMarkdownIndentedCodeCursor } from '../../../markdown/markdown-indented-code-cursor'
import { isRootAgentJournalItem } from '../../journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../journal/agent-session-journal-types'
import { isCodexJournalItemId, trimBlankLines } from './codex-heartbeat-display-text'

const CONTROL_OPEN = '\uE200'
const CONTROL_CLOSE = '\uE201'
const PENDING_CARD = '\uE200genui\uE202{"display_automation"'
const PENDING_WIDGET = '\uE200genui\uE202{"widget":"DisplayAutomation"}'
const PENDING_CARD_HEAD_LENGTH = 64
// Matched, not parsed: a JSON.parse throw per malformed control stalls the main process.
const CARD_PAYLOAD = /^\s*\{\s*"display_automation"\s*:\s*\{[^]*?"(?:automation_id|id)"\s*:\s*"[^"]/
const WIDGET_PAYLOAD = /^\s*\{\s*"widget"\s*:\s*"DisplayAutomation"\s*\}\s*$/
// Web-search refs such as `turn3search0`; hidden, as the journal doesn't keep which URL each names.
const CITATION_PAYLOAD = /^turn\d+[a-z]+\d+(?:\uE202turn\d+[a-z]+\d+)*$/
const PENDING_CITATION = /^\uE200(?:c|ci|cit|cite(?:\uE202[a-z\d]*)*)$/

function isLineStart(text: string, offset: number): boolean {
  return offset === 0 || text[offset - 1] === '\n' || text[offset - 1] === '\r'
}

/** Whether a control at an offset is in a code fence, span or indented block; ask in ascending order. */
function createCodeOffsetCheck(text: string): (offset: number) => boolean {
  const fences = getMarkdownFenceRanges(text)
  const inFence = createMarkdownFenceRangeCursor(fences)
  const inIndentedCode = createMarkdownIndentedCodeCursor(text, fences)
  const spans = createMarkdownCodeSpanScanner(text)
  let tick = text.indexOf('`')
  let spanEnd = 0
  return (offset) => {
    while (tick !== -1 && tick < offset) {
      const closed = spans.findSpanEnd(tick)
      spanEnd = closed ?? spanEnd
      tick = text.indexOf('`', closed ?? skipMarkdownBacktickRun(text, tick))
    }
    // A control that starts its line has no indent, so the usual standalone card skips that scan.
    return (
      inFence(offset) || offset < spanEnd || (!isLineStart(text, offset) && inIndentedCode(offset))
    )
  }
}

/** Drop the whole line for a standalone card or citation, but only the control for an inline one. */
function withoutCodexControls(text: string): string {
  if (!text.includes(CONTROL_OPEN) || !text.includes(CONTROL_CLOSE)) {
    return text
  }
  const inCode = createCodeOffsetCheck(text)
  const controls =
    /(^[ \t]+)?\uE200(genui|cite)\uE202([^\uE200\uE201]*)\uE201([ \t]*(?:\r\n?|\n|$))?/gm
  return text.replace(controls, (raw, indent, kind, payload, lineEnd, offset) => {
    const hidden =
      kind === 'cite'
        ? CITATION_PAYLOAD.test(payload)
        : CARD_PAYLOAD.test(payload) || WIDGET_PAYLOAD.test(payload)
    if ((indent && /\t| {4}/.test(indent)) || inCode(offset) || !hidden) {
      return raw
    }
    const endsLine = lineEnd !== undefined || offset + raw.length === text.length
    return isLineStart(text, offset) && endsLine ? '' : (indent ?? '') + (lineEnd ?? '')
  })
}

/** Holds a card or citation still being typed at the tail; only for streaming text, as a finished reply shows it. */
export function withoutPendingCodexAutomationCard(text: string): string {
  // A held control has no line break, so earlier lines need no search.
  if (!text.includes(CONTROL_OPEN, text.lastIndexOf('\n') + 1)) {
    return text
  }
  const start = text.lastIndexOf(CONTROL_OPEN)
  const tail = text.slice(start)
  const head = tail.slice(0, PENDING_CARD_HEAD_LENGTH).replace(/[ \t]/g, '')
  const pending =
    !/[\r\n\uE201]/.test(tail) &&
    (head.startsWith(PENDING_CARD) ||
      PENDING_CARD.startsWith(head) ||
      PENDING_WIDGET.startsWith(head) ||
      PENDING_CITATION.test(tail))
  return pending && !createCodeOffsetCheck(text)(start) ? text.slice(0, start) : text
}

/** A root Codex reply without its automation cards and web-search citations; null when they were all it said. */
export function withoutCodexAutomationCardBlocks(
  item: AgentJournalRenderItem
): AgentJournalRenderItem | null {
  const { body } = item
  if (
    body.kind !== 'message' ||
    body.role !== 'assistant' ||
    !body.blocks.some((block) => block.type === 'text' && block.text.includes(CONTROL_OPEN)) ||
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
    const shown = withoutCodexControls(block.text)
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
