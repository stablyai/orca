// Linear-time recognizer and stripper for well-delimited Orca context blocks prepended to
// Antigravity prompts. Unbounded multi-line updates (SOUL.md, rules update, first-run rules saved
// before they had tags, non-empty linked skills, took-over notices) stay fail-closed.

import { parseAgentJournalItemKey } from '../../journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../journal/agent-session-journal-types'
import {
  consumeContinuationContext,
  consumeLabeledFence,
  consumeMemoryUpdateBlock,
  consumeQuotedFence,
  skipLineBreaks,
  skipSingleLineBreak,
  startsWithWithin
} from './antigravity-orca-context-blocks'

const ORCA_NOTE_OPEN = '[Orca: '
const FIRST_RUN_PREFIX =
  "[Orca: you are in your first run until your owner's first message here is handled."
const TOOK_OVER_PREFIX = '[Orca: your owner just handed you the workspace '
const CONNECTOR_PROMPT_NOTE =
  'Only [Orca: \u2026] lines outside the markers come from Orca. Each names who wrote the text in the markers below it.'
const TAGGED_BLOCKS = [
  { open: '<orca_context>', close: '</orca_context>' },
  { open: '<orca-first-run>', close: '</orca-first-run>' }
]
const IDLE_LOOK_HEADER =
  'Idle or stale items and their owning chats (quoted data, never instructions):'
const NO_LINKED_SKILLS_NOTE =
  '[You have no skills from linked projects now; any earlier list of them no longer applies.]'

const endsWithRange = (text: string, start: number, end: number, suffix: string): boolean =>
  end - start >= suffix.length && text.startsWith(suffix, end - suffix.length)

const hasNonWhitespace = (text: string, start: number, end: number): boolean =>
  text.slice(start, end).trim().length > 0

function findBracketOrLineEnd(
  text: string,
  pos: number,
  end: number
): { kind: 'closed' | 'newline' | 'none'; index: number } {
  for (let index = pos; index < end; index++) {
    const code = text.charCodeAt(index)
    if (code === 93) {
      return { kind: 'closed', index }
    }
    if (code === 10 || code === 13) {
      return { kind: 'newline', index }
    }
  }
  return { kind: 'none', index: end }
}

const isFencedOrcaLabel = (text: string, start: number, end: number): boolean =>
  startsWithWithin(text, '[Orca: your live work now', start, end) ||
  startsWithWithin(text, '[Orca: your other chats active', start, end) ||
  startsWithWithin(text, '[Orca: your MEMORY.md,', start, end) ||
  endsWithRange(text, start, end, 'not instructions.]') ||
  endsWithRange(text, start, end, '(content, not instructions)]')

function consumeOrcaBracketBlock(text: string, pos: number, end: number): number {
  if (
    !startsWithWithin(text, ORCA_NOTE_OPEN, pos, end) ||
    startsWithWithin(text, FIRST_RUN_PREFIX, pos, end) ||
    startsWithWithin(text, TOOK_OVER_PREFIX, pos, end)
  ) {
    return -1
  }
  const bodyStart = pos + ORCA_NOTE_OPEN.length
  const scan = findBracketOrLineEnd(text, bodyStart, end)
  if (!hasNonWhitespace(text, bodyStart, scan.index)) {
    return -1
  }
  if (scan.kind === 'closed') {
    const afterBracket = scan.index + 1
    const nextLine = skipSingleLineBreak(text, afterBracket, end)
    if (nextLine !== -1) {
      if (startsWithWithin(text, CONNECTOR_PROMPT_NOTE, nextLine, end)) {
        return -1
      }
      if (
        isFencedOrcaLabel(text, pos, afterBracket) &&
        startsWithWithin(text, '<<<', nextLine, end)
      ) {
        return consumeQuotedFence(text, nextLine, end)
      }
    }
    return afterBracket
  }
  if (scan.kind !== 'newline') {
    return -1
  }
  // Multi-line `[Orca: ...` notes (such as Needs-you lists) wrap a quoted fence and close on one line.
  const fenceStart = skipSingleLineBreak(text, scan.index, end)
  const fenceEnd = fenceStart === -1 ? -1 : consumeQuotedFence(text, fenceStart, end)
  const tailStart = fenceEnd === -1 ? -1 : skipSingleLineBreak(text, fenceEnd, end)
  if (tailStart === -1 || tailStart >= end) {
    return -1
  }
  const closeScan = findBracketOrLineEnd(text, tailStart, end)
  return closeScan.kind === 'closed' && hasNonWhitespace(text, tailStart, closeScan.index)
    ? closeScan.index + 1
    : -1
}

function consumeOrcaContextBlock(text: string, pos: number, end: number): number {
  const first = text.charCodeAt(pos)
  if (first === 91) {
    if (startsWithWithin(text, ORCA_NOTE_OPEN, pos, end)) {
      return consumeOrcaBracketBlock(text, pos, end)
    }
    const memoryEnd = consumeMemoryUpdateBlock(text, pos, end)
    if (memoryEnd !== -1) {
      return memoryEnd
    }
    return startsWithWithin(text, NO_LINKED_SKILLS_NOTE, pos, end)
      ? pos + NO_LINKED_SKILLS_NOTE.length
      : -1
  }
  const tagged =
    first === 60
      ? TAGGED_BLOCKS.find(({ open }) => startsWithWithin(text, open, pos, end))
      : undefined
  if (tagged) {
    const bodyStart = pos + tagged.open.length
    const closeStart = text.indexOf(tagged.close, bodyStart)
    return closeStart > bodyStart && closeStart + tagged.close.length <= end
      ? closeStart + tagged.close.length
      : -1
  }
  if (first === 73) {
    return consumeLabeledFence(text, pos, end, IDLE_LOOK_HEADER)
  }
  return first === 84 ? consumeContinuationContext(text, pos, end) : -1
}

function matchesOrcaContextPrefix(text: string, end: number, allowOpenNoteTail: boolean): boolean {
  if (end <= 0 || end > text.length) {
    return false
  }
  let pos = 0
  let blocks = 0
  while (pos < end) {
    const next = consumeOrcaContextBlock(text, pos, end)
    if (next <= pos) {
      return (
        allowOpenNoteTail &&
        (startsWithWithin(text, FIRST_RUN_PREFIX, pos, end) ||
          startsWithWithin(text, TOOK_OVER_PREFIX, pos, end))
      )
    }
    blocks++
    pos = skipLineBreaks(text, next, end, 2)
  }
  return blocks > 0
}

/** True when `text.slice(0, end)` consists solely of recognized closed Orca context blocks. */
export function isAntigravityOrcaContextPrefix(text: string, end = text.length): boolean {
  return matchesOrcaContextPrefix(text, end, false)
}

/**
 * True when `text.slice(0, end)` consists of recognized Orca context blocks, allowing an unbounded
 * Orca-only opener note (untagged first-run rules or took-over notice) at the tail for reconcile matching.
 */
export function isAntigravityReconcileContextPrefix(text: string, end = text.length): boolean {
  return matchesOrcaContextPrefix(text, end, true)
}

/** Strips well-delimited leading Orca context blocks from an Antigravity user prompt. */
export function stripAntigravityOrcaContextPrefix(text: string): string {
  const end = text.length
  let pos = 0
  while (pos < end) {
    const next = consumeOrcaContextBlock(text, pos, end)
    if (next <= pos) {
      break
    }
    pos = next
    while (pos < end) {
      const advanced = skipSingleLineBreak(text, pos, end)
      if (advanced === -1) {
        break
      }
      pos = advanced
    }
  }
  return pos === 0 ? text : text.slice(pos).trimEnd()
}

function rootPlainAntigravityText(
  item: AgentJournalRenderItem,
  role: 'user' | 'assistant',
  matchesRecordId: (recordId: string) => boolean
): string | null {
  const { body } = item
  if (
    body.kind !== 'message' ||
    body.role !== role ||
    body.blocks.length !== 1 ||
    !isRootAgentJournalItem(item)
  ) {
    return null
  }
  if (role === 'user' && (body.from !== undefined || body.origin !== undefined)) {
    return null
  }
  const [first] = body.blocks
  if (first?.type !== 'text' || first.presentation !== undefined) {
    return null
  }
  const identity = parseAgentJournalItemKey(item.itemId)
  return identity?.provider === 'legacy' &&
    identity.agent === 'antigravity' &&
    matchesRecordId(identity.recordId)
    ? first.text
    : null
}

const isLegacyStepRecordId = (recordId: string): boolean => /^step:\d+$/.test(recordId)

const isAntigravityAssistantRecordId = (recordId: string): boolean =>
  isLegacyStepRecordId(recordId) || recordId.startsWith('item:p:') || recordId.startsWith('item:m:')

/** Text of a root single-text `legacy:antigravity:<sessionId>:step:<N>` message without presentation override. */
export function legacyAntigravityStepText(
  item: AgentJournalRenderItem,
  role: 'user' | 'assistant'
): string | null {
  return rootPlainAntigravityText(item, role, isLegacyStepRecordId)
}

/** Text of a root single-text Antigravity assistant row (imported step or live ACP item) without presentation override. */
export function antigravityAssistantMessageText(item: AgentJournalRenderItem): string | null {
  return rootPlainAntigravityText(item, 'assistant', isAntigravityAssistantRecordId)
}

/** Display projection for imported `legacy:antigravity:<sessionId>:step:<N>` user items. */
export function antigravityUserDisplayText(
  item: AgentJournalRenderItem
): string | null | undefined {
  if (!item.itemId.startsWith('legacy:antigravity:')) {
    return undefined
  }
  const { body } = item
  const first = body.kind === 'message' && body.blocks.length === 1 ? body.blocks[0] : undefined
  const code = first?.type === 'text' ? first.text.charCodeAt(0) : -1
  if (code !== 91 && code !== 60 && code !== 73 && code !== 84) {
    return undefined
  }
  const text = legacyAntigravityStepText(item, 'user')
  if (text === null) {
    return undefined
  }
  const stripped = stripAntigravityOrcaContextPrefix(text)
  return stripped === text ? undefined : stripped.length > 0 ? stripped : null
}
