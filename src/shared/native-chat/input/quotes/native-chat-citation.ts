// A selection quoted from an agent reply, kept beside the words it was quoted into so the quote
// can jump back to the paragraph it came from.
import * as z from 'zod'
import { lazyZodSchema } from '../../../schema/lazy-zod-schema'
import { createNonSecureContextUuid } from '../../../identifiers/non-secure-context-uuid'
import { stripHiddenPromptCharacters } from '../../../text/prompt-hidden-characters'
import { selectedTextEdges } from './selection-edge-walker'

export const MAX_NATIVE_CHAT_CITATIONS = 32
export const MAX_NATIVE_CHAT_CITATION_SNAPSHOT = 16_000
export const MAX_NATIVE_CHAT_CITATION_LEAD = 200

/** Where a quote starts in its message: the ordinal of its first paragraph among the message's
 *  leaf text blocks, how many blocks it spans, and the quoted words' opening, which proves the
 *  ordinal still names the block that holds them. Only what was selected is kept. */
export type NativeChatCitationAnchor = {
  block: number
  blocks: number
  lead: string
}

export type NativeChatCitation = {
  /** Identity of the quote group, fixed when it is added to the draft. */
  groupId: string
  sessionId: string
  messageId: string
  /** The subagent whose rows hold the passage, when it is not in the conversation's own rows. */
  subagentId?: string
  anchor: NativeChatCitationAnchor
  /** The quoted words, kept so the quote still reads when its source is gone. */
  snapshot: string
}

export const NativeChatCitationSchema = lazyZodSchema(() =>
  z
    .object({
      groupId: z.string().min(1).max(128),
      sessionId: z.string().min(1).max(256),
      messageId: z.string().min(1).max(256),
      subagentId: z.string().min(1).max(256).optional(),
      anchor: z
        .object({
          block: z.number().int().nonnegative(),
          blocks: z.number().int().positive(),
          lead: z.string().max(MAX_NATIVE_CHAT_CITATION_LEAD)
        })
        .strict(),
      snapshot: z.string().min(1).max(MAX_NATIVE_CHAT_CITATION_SNAPSHOT)
    })
    .strict()
)

/** A message's citations as a journal row stores them: open like the row, so a citation a newer
 *  build writes never turns the message malformed. */
export const NativeChatCitationsSchema = lazyZodSchema(() =>
  z.array(NativeChatCitationSchema.loose()).max(MAX_NATIVE_CHAT_CITATIONS)
)

export type NativeChatCitationMatch = {
  citation: NativeChatCitation
  /** Offsets of the quote's first `>` and of the line it starts on, in the text it was matched in. */
  start: number
  lineStart: number
}

const QUOTE_LINE = /^ {0,3}> ?/
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})\s*$/
/** Lines that start a block of their own, so they end a quote instead of continuing its paragraph. */
const PARAGRAPH_BREAK =
  /^ {0,3}(?:#{1,6}(?:[ \t]|$)|[-+*][ \t]|\d{1,9}[.)][ \t]|<|(?:=+|-+|\*{3,}|_{3,})[ \t]*$)/

function quoteWords(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** The top-level `>` runs of `text`, each with the offsets of its first `>` and of the line that
 *  `>` is on; fenced code is not a quote, and a quote's lazy continuation lines belong to it. */
function quoteBlocks(text: string): { start: number; lineStart: number; content: string }[] {
  const blocks: { start: number; lineStart: number; content: string }[] = []
  let fence: string | null = null
  let open: { start: number; lineStart: number; lines: string[] } | null = null
  let at = 0
  const close = (): void => {
    if (open) {
      blocks.push({ start: open.start, lineStart: open.lineStart, content: open.lines.join('\n') })
      open = null
    }
  }
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    const lineStart = at
    at += raw.length + 1
    const mark = FENCE_OPEN.exec(line)?.[1]
    if (fence !== null) {
      // A closing fence is the same character and at least as long as the one that opened it.
      if (FENCE_CLOSE.test(line) && mark?.startsWith(fence)) {
        fence = null
      }
      continue
    }
    if (mark) {
      close()
      fence = mark
      continue
    }
    const quoted = QUOTE_LINE.exec(line)
    if (!quoted) {
      if (open && line.trim() !== '' && !PARAGRAPH_BREAK.test(line)) {
        open.lines.push(line)
        continue
      }
      close()
      continue
    }
    open ??= { start: lineStart + quoted[0].indexOf('>'), lineStart, lines: [] }
    open.lines.push(line.slice(quoted[0].length))
  }
  close()
  return blocks
}

/** Each citation to a quote block that still reads as its snapshot, in the order the blocks sit.
 *  Where the text holds more copies of a citation's words than there are citations for them, or
 *  fewer, the copies cannot be told apart and all of them stay plain Markdown. */
export function matchNativeChatCitations(
  text: string,
  citations: readonly NativeChatCitation[]
): NativeChatCitationMatch[] {
  const blocks = quoteBlocks(text)
  const groups = new Map<string, { blocks: number[]; citations: NativeChatCitation[] }>()
  const seen = new Set<string>()
  for (const citation of citations) {
    if (seen.has(citation.groupId)) {
      continue
    }
    seen.add(citation.groupId)
    const words = quoteWords(citation.snapshot)
    const group = groups.get(words) ?? { blocks: [], citations: [] }
    group.citations.push(citation)
    groups.set(words, group)
  }
  blocks.forEach((block, index) => {
    groups.get(quoteWords(block.content))?.blocks.push(index)
  })
  const matches: NativeChatCitationMatch[] = []
  for (const { blocks: indexes, citations: held } of groups.values()) {
    if (indexes.length !== held.length) {
      continue
    }
    indexes.forEach((index, at) => {
      matches.push({
        citation: held[at]!,
        start: blocks[index]!.start,
        lineStart: blocks[index]!.lineStart
      })
    })
  }
  return matches.sort((left, right) => left.start - right.start)
}

/** The citations a body of text still carries, as the message it becomes stores them. */
export function sentNativeChatCitations(
  text: string,
  citations: readonly NativeChatCitation[] | undefined
): NativeChatCitation[] {
  return matchNativeChatCitations(text, citations ?? [])
    .map(({ citation }) => citation)
    .slice(0, MAX_NATIVE_CHAT_CITATIONS)
}

const CITATION_BLOCK_SELECTOR = 'p, li, blockquote, pre, h1, h2, h3, h4, h5, h6, td, th, dt, dd'
/** A list item's own words beside the list nested in it; the renderer wraps them in a span. */
const CITATION_RUN_SELECTOR = 'li > span'

/** The message's text blocks in reading order: its leaf blocks, and the inline run a list item
 *  holds beside the list nested in it, which no leaf block covers. */
export function nativeChatCitationBlocks(source: Element): HTMLElement[] {
  const blocks = source.querySelectorAll<HTMLElement>(
    `${CITATION_BLOCK_SELECTOR}, ${CITATION_RUN_SELECTOR}`
  )
  return [...blocks].filter((block) =>
    block.matches(CITATION_BLOCK_SELECTOR)
      ? !block.querySelector(CITATION_BLOCK_SELECTOR)
      : block.textContent?.trim() !== '' &&
        !block.querySelector(CITATION_BLOCK_SELECTOR) &&
        block.parentElement?.querySelector(CITATION_BLOCK_SELECTOR) !== null
  )
}

function citationLead(text: string): string {
  return quoteWords(text).slice(0, MAX_NATIVE_CHAT_CITATION_LEAD)
}

function elementOf(node: Node): Element | null {
  return node instanceof Element ? node : node.parentElement
}

/** A drawn block's words as a selection reads them: a `<br>` is a line break, and hidden prompt
 *  characters are left out as they are from the snapshot. */
function blockWords(block: Element): string {
  const parts: string[] = []
  const visit = (node: Node): void => {
    if (node instanceof Text) {
      parts.push(node.data)
      return
    }
    if (node.nodeName === 'BR') {
      parts.push('\n')
      return
    }
    for (const child of node.childNodes) {
      visit(child)
    }
  }
  visit(block)
  return quoteWords(stripHiddenPromptCharacters(parts.join('')).text)
}

/** The citation a selected range of a reply stands for, or null where it cannot name one. */
export function readNativeChatCitation(range: Range, text: string): NativeChatCitation | null {
  const source = elementOf(range.startContainer)?.closest<HTMLElement>(
    '[data-native-chat-quote-source-message-id]'
  )
  const sessionId = source?.dataset.nativeChatQuoteSourceSessionId
  const messageId = source?.dataset.nativeChatQuoteSourceMessageId
  const subagentId = source?.dataset.nativeChatQuoteSourceSubagentId
  // The draft holds the quote without hidden characters, so the snapshot is taken the same way.
  const snapshot = stripHiddenPromptCharacters(text).text
  if (
    !source ||
    !sessionId ||
    !messageId ||
    snapshot === '' ||
    snapshot.length > MAX_NATIVE_CHAT_CITATION_SNAPSHOT
  ) {
    return null
  }
  const blocks = nativeChatCitationBlocks(source)
  const blockAt = (node: Node): number => blocks.findIndex((block) => block.contains(node))
  // A range can begin or end on a container rather than on the words; the selected text names them.
  const edges = selectedTextEdges(range)
  const first = blockAt(edges?.first ?? range.startContainer)
  const last = blockAt(edges?.last ?? range.endContainer)
  if (first < 0 || last < 0) {
    return null
  }
  return {
    groupId: createNonSecureContextUuid(),
    sessionId,
    messageId,
    ...(subagentId ? { subagentId } : {}),
    anchor: {
      block: first,
      blocks: last - first + 1,
      lead: citationLead(snapshot)
    },
    snapshot
  }
}

/** The blocks an anchor names, or null when it cannot name exactly one passage: the ordinal still
 *  proves itself by holding the quoted words, else those words must remain in one block only. */
export function resolveNativeChatCitationBlocks(
  blocks: readonly HTMLElement[],
  anchor: NativeChatCitationAnchor
): HTMLElement[] | null {
  const named = blocks.slice(anchor.block, anchor.block + anchor.blocks)
  if (
    anchor.lead !== '' &&
    named.length === anchor.blocks &&
    named.map(blockWords).join(' ').includes(anchor.lead)
  ) {
    return named
  }
  const alike = blocks.filter(
    (block) => anchor.lead !== '' && blockWords(block).includes(anchor.lead)
  )
  return alike.length === 1 ? alike : null
}
