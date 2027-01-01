import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../journal/agent-session-journal-producer'
import { codexBrowserCompletionTitle } from '../journal/codex-browser-completion'
import {
  withoutNativeChatVisualDirectiveLines,
  withoutNativeChatVisualDirectiveLinesInBlocks,
  withoutNativeChatWebhookDirectiveLines,
  withoutNativeChatWebhookDirectiveLinesInBlocks
} from '../../native-chat/visuals/native-chat-visual-markdown'
import { withoutCodexAutomationCardBlocks } from '../view/messages/codex-automation-cards'
import { antigravityAssistantEchoDisplayText } from '../view/messages/antigravity-task-notice-echo-display-text'
import { isQuietBotMessageBlocks, isQuietBotResult } from '../../bot-quiet-result'
import type { NativeChatBlock } from '../../native-chat/native-chat-types'

// The cloud redacts webhook keys from every post, so one the blocks split must reach it whole. A key
// written raw, Markdown-escaped, percent-encoded or JSON-escaped is one run of these characters.
const KEY_CHAR = /[\w%\\-]/
const ESCAPED_KEY_CHAR = /%([0-9A-Fa-f]{2})|\\u00([0-9A-Fa-f]{2})|\\([_-])/g

const isWebhookKey = (run: string): boolean =>
  run
    .replace(ESCAPED_KEY_CHAR, (_, percent, json, markdown) =>
      typeof markdown === 'string'
        ? markdown
        : String.fromCharCode(Number.parseInt(percent ?? json, 16))
    )
    .includes('orcawh_')

const RUN_AFTER = /[\w%\\-]*/y

type KeyRun = { end: number; isKey: boolean }

/** The run of key characters the block boundary at `offset` falls inside, or null at a run's edge.
 *  A run that reached back past `from`, the previous boundary, would have held that boundary too. */
function keyRunAt(whole: string, from: number, offset: number): KeyRun | null {
  if (
    offset === 0 ||
    offset >= whole.length ||
    !KEY_CHAR.test(whole[offset - 1]!) ||
    !KEY_CHAR.test(whole[offset]!)
  ) {
    return null
  }
  let start = offset - 1
  while (start > from && KEY_CHAR.test(whole[start - 1]!)) {
    start -= 1
  }
  RUN_AFTER.lastIndex = offset
  const end = offset + RUN_AFTER.exec(whole)![0].length
  return { end, isKey: isWebhookKey(whole.slice(start, end)) }
}

/** Keep webhook keys intact even when a key spans several text blocks. */
function assistantProseChunks(blocks: readonly NativeChatBlock[]): string[] {
  const texts = blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
  if (texts.length < 2) {
    return texts
  }
  const whole = texts.join('')
  const chunks: string[] = []
  let start = 0
  let offset = 0
  let previous = 0
  let run: KeyRun | null = null
  for (const text of texts.slice(0, -1)) {
    offset += text.length
    // Boundaries only move forward, so a run is reused until a boundary passes its end.
    if (!run || offset >= run.end) {
      run = keyRunAt(whole, previous, offset)
    }
    previous = offset
    if (!run?.isKey) {
      chunks.push(whole.slice(start, offset))
      start = offset
    }
  }
  chunks.push(whole.slice(start))
  return chunks
}

export function assistantProse(blocks: readonly NativeChatBlock[]): string {
  return assistantProseChunks(blocks).join('\n')
}

/** Whether the blocks show only text: no visual directive and no other kind of block. */
export function hasOnlyPlainTextBlocks(blocks: readonly NativeChatBlock[]): boolean {
  return blocks.every(
    (block) =>
      block.type === 'text' && withoutNativeChatVisualDirectiveLines(block.text) === block.text
  )
}

/** A root agent message's prose, without visual directives, which belong only in the transcript,
 *  or Codex automation cards; empty for any other row. */
export function rootAssistantProse(source: AgentJournalRenderItem): string {
  return rootAssistantText(source, 'all')
}

/** The same prose with its visual directives, for a place that draws the pages they name. */
export function rootAssistantProseWithPages(source: AgentJournalRenderItem): string {
  return rootAssistantText(source, 'webhook')
}

function rootAssistantText(source: AgentJournalRenderItem, kind: 'all' | 'webhook'): string {
  const item = withoutCodexAutomationCardBlocks(source)
  if (!item) {
    return ''
  }
  const { body } = item
  if (
    !isRootAgentJournalItem(item) ||
    body.kind !== 'message' ||
    body.role !== 'assistant' ||
    codexBrowserCompletionTitle(item) !== null
  ) {
    return ''
  }
  const echo = antigravityAssistantEchoDisplayText(item)
  if (echo !== undefined) {
    return kind === 'all'
      ? withoutNativeChatVisualDirectiveLines(echo ?? '')
      : withoutNativeChatWebhookDirectiveLines(echo ?? '')
  }
  const chunks = assistantProseChunks(body.blocks)
  return kind === 'all'
    ? withoutNativeChatVisualDirectiveLinesInBlocks(chunks)
    : withoutNativeChatWebhookDirectiveLinesInBlocks(chunks)
}

export function isQuietAssistantRow(
  item: AgentJournalRenderItem | undefined,
  prose: string
): boolean {
  return (
    isQuietBotResult(prose) ||
    (item?.body.kind === 'message' && isQuietBotMessageBlocks(item.body.blocks))
  )
}
