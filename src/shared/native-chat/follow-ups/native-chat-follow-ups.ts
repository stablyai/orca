// A reply can end in a ```next fence listing next steps, which the chat offers as buttons:
// [{"label":"Find risks","prompt":"Review the plan for risks.","reason":"Before you start."}]

import {
  createMarkdownFenceTracker,
  forEachMarkdownLine
} from '../../markdown/markdown-fence-scanner'

const MAX_FOLLOW_UPS = 3
const LABEL_MAX_CHARS = 30
const PROMPT_MAX_CHARS = 300
const REASON_MAX_CHARS = 80

// One kind of mark on a line of its own: the tracker also closes on a mixed run, which Markdown doesn't.
const CLOSING_FENCE = /^ {0,3}(?:`{3,}|~{3,}) *$/
const ENDS_IN_FENCE = /(?:^|[\r\n]) {0,3}(?:`{3,}|~{3,})$/
// Unindented, so a fence inside a list item or a quotation is never taken as the reply's own.
const NEXT_FENCE_OPENER = /^(?:`{3,}|~{3,})[ \t]*next[ \t]*$/
// Controls and line breaks, plus the direction overrides that make text read unlike what is sent.
const UNSAFE_TEXT = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u

export type NativeChatFollowUp = { label: string; prompt: string; reason: string | null }

export type NativeChatFollowUpSplit = {
  /** The reply without its fence. */
  text: string
  followUps: readonly NativeChatFollowUp[]
}

function plainText(value: unknown, maxChars: number): string | null {
  if (typeof value !== 'string' || UNSAFE_TEXT.test(value)) {
    return null
  }
  const text = value.trim()
  return text !== '' && Array.from(text).length <= maxChars ? text : null
}

function readFollowUp(entry: unknown): NativeChatFollowUp | null {
  if (typeof entry !== 'object' || entry === null) {
    return null
  }
  const label = plainText('label' in entry ? entry.label : null, LABEL_MAX_CHARS)
  const prompt = plainText('prompt' in entry ? entry.prompt : null, PROMPT_MAX_CHARS)
  if (label === null || prompt === null || prompt.startsWith('-')) {
    return null
  }
  return {
    label,
    prompt,
    reason: plainText('reason' in entry ? entry.reason : null, REASON_MAX_CHARS)
  }
}

function readFollowUps(json: string): NativeChatFollowUp[] {
  let entries: unknown
  try {
    entries = JSON.parse(json)
  } catch {
    return []
  }
  if (!Array.isArray(entries)) {
    return []
  }
  const byPrompt = new Map<string, NativeChatFollowUp>()
  for (const entry of entries) {
    const followUp = byPrompt.size < MAX_FOLLOW_UPS ? readFollowUp(entry) : null
    if (followUp && !byPrompt.has(followUp.prompt)) {
      byPrompt.set(followUp.prompt, followUp)
    }
  }
  return [...byPrompt.values()]
}

/** Splits a finished reply from the `next` fence that closes it; null when it offers nothing. */
export function splitNativeChatFollowUps(words: string): NativeChatFollowUpSplit | null {
  const reply = words.trimEnd()
  if (!ENDS_IN_FENCE.test(reply)) {
    return null
  }
  const tracker = createMarkdownFenceTracker()
  let opener = { start: 0, bodyStart: 0 }
  let body: string | null = null
  let misread = false
  forEachMarkdownLine(reply, (lineStart, lineEnd, nextLineStart) => {
    const wasInside = tracker.insideFence
    tracker.consumeRange(reply, lineStart, lineEnd)
    if (!wasInside && tracker.insideFence) {
      opener = { start: lineStart, bodyStart: nextLineStart }
    }
    // Every line sets it, so only a fence that closes on the reply's last line is left.
    body = wasInside && !tracker.insideFence ? reply.slice(opener.bodyStart, lineStart) : null
    // Past a mixed run Markdown is still inside that fence, so a later one is only its example.
    misread ||= body !== null && !CLOSING_FENCE.test(reply.slice(lineStart, lineEnd))
  })
  const openerLine = reply.slice(opener.start, opener.bodyStart).replace(/[\r\n]+$/, '')
  if (misread || body === null || !NEXT_FENCE_OPENER.test(openerLine)) {
    return null
  }
  const followUps = readFollowUps(body)
  return followUps.length > 0 ? { text: reply.slice(0, opener.start).trimEnd(), followUps } : null
}
