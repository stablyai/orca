import type { Blockquote, RootContent } from 'mdast'
import { isNativeChatDirectiveLine } from '../native-chat/visuals/native-chat-visual-directive'
import { createMarkdownFenceTracker } from './markdown-fence-scanner'

const INSIGHT_HEADING = '★ Insight'
const OPENING_START = `\`${INSIGHT_HEADING}`
export const CLAUDE_INSIGHT_TITLE = 'Insight'
// A rule without its closing backtick is still arriving.
const OPENING_RULE = /^`★ Insight(?: ─{3,}`\s*| ?─*)$/
const CLOSING_RULE = /^`─{3,}`\s*$/
const PARTIAL_CLOSING_RULE = /^(?:`─*)?$/
const GITHUB_ALERT_LINE = /^ {0,3}> {0,4}\[![a-z]+\]/i
// Past this, an insight still missing its closing rule would quote and re-parse a whole streaming reply.
const MAX_OPEN_INSIGHT_LINES = 100

/**
 * Claude Code's output styles frame an insight between inline-code rules drawn for a terminal. Quotes
 * the lines between them under a heading, one line for one line, so Markdown reads them as one block.
 * While `growing`, a line that may yet become a rule is held back: text that only extends keeps its
 * finished blocks, and a rewrite redraws them all.
 */
export function quoteClaudeInsights(markdown: string, growing: boolean): string {
  const source = growing ? withoutPartialOpeningRule(markdown) : markdown
  if (!source.includes(INSIGHT_HEADING)) {
    return source
  }
  const lines = source.split(/\r?\n/)
  const fences = createMarkdownFenceTracker()
  let start = -1
  let changed = false
  const quoteUntil = (end: number): void => {
    lines[start] = `> ###### ${INSIGHT_HEADING}`
    for (let index = start + 1; index < end; index++) {
      lines[index] = `> ${lines[index]}`
    }
    start = -1
    changed = true
  }
  lines.forEach((line, index) => {
    if (fences.consume(line) || fences.insideFence) {
      return
    }
    if (OPENING_RULE.test(line)) {
      start = index
    } else if (start !== -1 && CLOSING_RULE.test(line)) {
      quoteUntil(index)
      lines[index] = ''
    } else if (isNativeChatDirectiveLine(line) || GITHUB_ALERT_LINE.test(line)) {
      // Charts, cards and alerts only draw at the top level, so an insight holding one stays unquoted.
      start = -1
    }
  })
  if (growing && start !== -1 && lines.length - start <= MAX_OPEN_INSIGHT_LINES) {
    if (!fences.insideFence && PARTIAL_CLOSING_RULE.test(lines.at(-1) ?? '')) {
      lines.pop()
    }
    quoteUntil(lines.length)
  }
  return changed ? lines.join('\n') : source
}

function withoutPartialOpeningRule(markdown: string): string {
  const lineStart = markdown.lastIndexOf('\n') + 1
  const line = markdown.slice(lineStart)
  return line !== OPENING_START && OPENING_START.startsWith(line)
    ? markdown.slice(0, lineStart)
    : markdown
}

/** Whether `node` is a quote `quoteClaudeInsights` wrote; takes off its heading, which the callout's title replaces. */
export function takeClaudeInsightHeading(node: RootContent): node is Blockquote {
  const heading = node.type === 'blockquote' ? node.children[0] : undefined
  const text =
    heading?.type === 'heading' && heading.children.length === 1 ? heading.children[0] : undefined
  if (node.type !== 'blockquote' || text?.type !== 'text' || text.value !== INSIGHT_HEADING) {
    return false
  }
  node.children.shift()
  return true
}
