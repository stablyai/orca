/** Chromium voices can stall on long utterances, so speech is queued in sentence-sized chunks. */
export const READ_ALOUD_CHUNK_MAX_CHARS = 220

// Fences also open inside list items and quotes; backticks later on the line make it inline code.
const FENCE_OPEN = /^(?:\s|>|[-*+]\s|\d+[.)]\s)*(`{3,}(?!.*`)|~{3,})/
const URL_PATTERN = /<?https?:\/\/[^\s>)]+>?/g

/** Turns an agent's markdown reply into prose a voice can read: code blocks become `codeLabel`, URLs and markup drop out. */
export function agentReplySpeechText(markdown: string, codeLabel: string): string {
  const sentences: string[] = []
  let fence: string | null = null
  for (const line of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    const marker = FENCE_OPEN.exec(line)?.[1]
    if (fence !== null) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) {
        fence = null
      }
      continue
    }
    if (marker) {
      fence = marker
      pushSentence(sentences, codeLabel)
      continue
    }
    pushSentence(sentences, speakableLine(line))
  }
  return sentences.join(' ')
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
    const at = cut > 0 ? cut : maxChars
    pieces.push(rest.slice(0, at).trim())
    rest = rest.slice(at).trim()
  }
  pieces.push(rest)
  return pieces
}
