/** Chromium voices can stall on long utterances, so speech is queued in sentence-sized chunks. */
export const READ_ALOUD_CHUNK_MAX_CHARS = 220

// Fences also open inside list items and quotes; backticks later on the line make it inline code.
const FENCE_OPEN = /^((?:\s|>|[-*+]\s|\d+[.)]\s)*)(`{3,}(?!.*`)|~{3,})/
const LIST_MARKER = /^( *)([-*+]|\d{1,9}[.)])( +)(?=\S)/
const INDENTED_CODE_COLUMNS = 4
const URL_PATTERN = /<?https?:\/\/[^\s>)]+>?/g

type OpenFence = { marker: string; quoted: boolean; depth: number; column: number }

/** Turns an agent's markdown reply into prose a voice can read: code blocks become `codeLabel`, URLs and markup drop out. */
export function agentReplySpeechText(markdown: string, codeLabel: string): string {
  const sentences: string[] = []
  const readBlock = markdownBlockReader()
  let fence: OpenFence | null = null
  for (const line of markdown.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n')) {
    if (fence && !leavesFenceContainer(line, fence)) {
      if (closesFence(line, fence)) {
        fence = null
      }
      continue
    }
    const opened = FENCE_OPEN.exec(line)
    const { indentedCode, depth, column } = readBlock(line, opened !== null)
    fence = opened ? { marker: opened[2], quoted: opened[1].includes('>'), depth, column } : null
    pushSentence(sentences, fence || indentedCode ? codeLabel : speakableLine(line.trim()))
  }
  return sentences.join(' ')
}

/** The end of a quote or list item also ends a fence left open inside it. */
function leavesFenceContainer(line: string, fence: OpenFence): boolean {
  if (fence.quoted && !/^\s*>/.test(line)) {
    return true
  }
  const { text } = splitQuote(line, [], fence.depth)
  return text.trim() !== '' && text.length - text.trimStart().length < fence.column
}

function closesFence(line: string, fence: OpenFence): boolean {
  const marker = (fence.quoted ? /^[\s>]*(`{3,}|~{3,})\s*$/ : /^\s*(`{3,}|~{3,})\s*$/).exec(
    line
  )?.[1]
  return (
    marker !== undefined && marker[0] === fence.marker[0] && marker.length >= fence.marker.length
  )
}

/** Tracks list nesting, because four columns are code after a blank line but plain text under a list item. */
function markdownBlockReader(): (
  line: string,
  opensFence: boolean
) => { indentedCode: boolean; depth: number; column: number } {
  // Content columns of the open list items, one stack per quote depth.
  const itemsByDepth: number[][] = [[]]
  let depth = 0
  let inParagraph = false
  return (line, opensFence) => {
    const quote = splitQuote(line, itemsByDepth)
    if (quote.depth !== depth) {
      inParagraph = false
      itemsByDepth.length = Math.min(itemsByDepth.length, quote.depth + 1)
      while (itemsByDepth.length <= quote.depth) {
        itemsByDepth.push([])
      }
      depth = quote.depth
    }
    const items = itemsByDepth[depth]
    const block = (indentedCode: boolean) => ({ indentedCode, depth, column: items.at(-1) ?? 0 })
    if (!quote.text.trim()) {
      inParagraph = false
      return block(false)
    }
    let text = quote.text
    let column = text.length - text.trimStart().length
    if (!inParagraph || opensFence || LIST_MARKER.test(text)) {
      while (items.length > 0 && column < (items.at(-1) ?? 0)) {
        items.pop()
      }
    }
    if (!inParagraph && !opensFence && column - (items.at(-1) ?? 0) >= INDENTED_CODE_COLUMNS) {
      return block(true)
    }
    for (let marker = LIST_MARKER.exec(text); marker; marker = LIST_MARKER.exec(text)) {
      const [matched, indent, bullet, gap] = marker
      column = text === quote.text ? indent.length : column
      column += bullet.length + (gap.length > INDENTED_CODE_COLUMNS ? 1 : gap.length)
      items.push(column)
      text = text.slice(matched.length)
    }
    inParagraph = !opensFence && !/^\s{0,3}#{1,6}\s/.test(text)
    return block(false)
  }
}

function splitQuote(
  line: string,
  itemsByDepth: number[][],
  maxDepth = Infinity
): { depth: number; text: string } {
  let depth = 0
  let text = line
  for (;;) {
    const marker = /^( *)> ?/.exec(text)
    const base = itemsByDepth[depth]?.at(-1) ?? 0
    if (depth === maxDepth || !marker || marker[1].length - base >= INDENTED_CODE_COLUMNS) {
      return { depth, text }
    }
    depth++
    text = text.slice(marker[0].length)
  }
}

function pushSentence(sentences: string[], text: string): void {
  const trimmed = text.trim()
  if (!trimmed || sentences.at(-1) === trimmed) {
    return
  }
  // A line with no closing punctuation (heading, list item) still needs a pause after it.
  sentences.push(/[.!?:;…。！？：；]$/.test(trimmed) ? trimmed : `${trimmed}.`)
}

function speakableLine(line: string): string {
  if (
    /^\s*([-*_])(\s*\1){2,}\s*$/.test(line) ||
    /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line)
  ) {
    return ''
  }
  return line
    .replace(/<\/?[a-zA-Z][^>]*>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(URL_PATTERN, ' ')
    .replace(/`+([^`]+)`+/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/, '')
    .replace(/^\s*(>\s?)+/, '')
    .replace(/^\s*([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/, '')
    .replace(/(\*\*|__)(\S(?:.*?\S)?)\1/g, '$2')
    .replace(/\*(\S(?:.*?\S)?)\*/g, '$1')
    .replace(/(^|[^\w])_(\S(?:.*?\S)?)_(?=[^\w]|$)/g, '$1$2')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/\s*\|\s*/g, ', ')
    .replace(/^[,\s]+|[,\s]+$/g, '')
    .replace(/\s+/g, ' ')
}

/** Splits speech text into chunks of at most `maxChars`, breaking between sentences, then between words. */
export function readAloudChunks(text: string, maxChars = READ_ALOUD_CHUNK_MAX_CHARS): string[] {
  const chunks: string[] = []
  let current = ''
  for (const sentence of text.split(/(?<=[.!?…])\s+|(?<=[。！？])\s*/)) {
    for (const piece of splitLongSentence(sentence.trim(), maxChars)) {
      if (!piece) {
        continue
      }
      if (current && current.length + 1 + piece.length > maxChars) {
        chunks.push(current)
        current = piece
      } else {
        current = current ? `${current} ${piece}` : piece
      }
    }
  }
  if (current) {
    chunks.push(current)
  }
  return chunks
}

function splitLongSentence(sentence: string, maxChars: number): string[] {
  const pieces: string[] = []
  let rest = sentence
  while (rest.length > maxChars) {
    const cut = rest.lastIndexOf(' ', maxChars)
    // Cutting after a high surrogate would split an emoji.
    const splitsPair = /[\uD800-\uDBFF]/.test(rest[maxChars - 1])
    const at = cut > 0 ? cut : splitsPair ? maxChars + 1 : maxChars
    pieces.push(rest.slice(0, at).trim())
    rest = rest.slice(at).trim()
  }
  pieces.push(rest)
  return pieces
}
