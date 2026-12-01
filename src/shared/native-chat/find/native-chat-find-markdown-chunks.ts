const LINK_REF_DEF = /^[ \t]{0,3}\[[^\]]+\]:/m
const FENCE_LINE = /^[ \t]{0,3}(`{3,}|~{3,})/
const OPENING_FENCE = /^( {0,3})(`{3,}|~{3,})([^\r\n]*)$/
const CLOSING_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/
const HTML_OPEN_TAG = /<([a-z][a-z0-9-]*)\b[^>]*>/gi
const HTML_CLOSE_TAG = /<\/([a-z][a-z0-9-]*)\s*>/gi
const MARKDOWN_SYNTAX = /[*_`~[\]()!<>\\&$:=@.#|+\-\t\r\n]/
const TRAILING_BLOCK_MARKER =
  /^[ \t]{0,3}(?:#{1,6}|>|[-+*]|\d{1,9}[.)]|([-*_])(?:[ \t]*\1){2,}[ \t]*)$/
const VOID_HTML_TAGS = new Set(
  'area,base,br,col,embed,hr,img,input,link,meta,param,source,track,wbr'.split(',')
)

const PLAIN_TAIL_MIN_CHARS = 64

export type ParsedMarkdownChunk = {
  readonly segments: readonly string[]
  readonly startsWithPlainText: boolean
  readonly endsWithPlainText: boolean
}

export const isPurePlainParagraph = (block: string): boolean => !MARKDOWN_SYNTAX.test(block)

function hasBalancedHtml(text: string): boolean {
  if (!text.includes('<')) {
    return true
  }
  let openAngle = false
  let inComment = false
  for (let i = 0; i < text.length; i++) {
    if (inComment) {
      if (text.startsWith('-->', i)) {
        inComment = false
        i += 2
      }
      continue
    }
    if (text.startsWith('<!--', i)) {
      inComment = true
      i += 3
      continue
    }
    if (text[i] === '<') {
      openAngle = true
    } else if (text[i] === '>') {
      openAngle = false
    }
  }
  if (inComment || openAngle) {
    return false
  }
  let depth = 0
  for (const match of text.matchAll(HTML_OPEN_TAG)) {
    if (!VOID_HTML_TAGS.has(match[1]!.toLowerCase()) && !match[0].endsWith('/>')) {
      depth += 1
    }
  }
  for (const _m of text.matchAll(HTML_CLOSE_TAG)) {
    if (--depth < 0) {
      return false
    }
  }
  return depth === 0
}

/** Splits source into independently parseable top-level blocks at blank lines outside open fences, math, or HTML. */
export function splitStableMarkdownBlocks(source: string): string[] {
  if (!source.includes('\n\n') || LINK_REF_DEF.test(source)) {
    return [source]
  }
  const blocks: string[] = []
  let fenceChar: '`' | '~' | null = null
  let fenceLen = 0
  let inDollarMath = false
  let inBracketMath = false
  let current: string[] = []
  const flush = (): void => {
    if (current.length > 0) {
      blocks.push(current.join('\n'))
      current = []
    }
  }
  for (const line of source.split('\n')) {
    const trimmed = line.trim()
    if (
      fenceChar === null &&
      !inDollarMath &&
      !inBracketMath &&
      trimmed === '' &&
      current.length > 0 &&
      hasBalancedHtml(current.join('\n'))
    ) {
      flush()
      continue
    }
    current.push(line)
    const fence = FENCE_LINE.exec(line)
    if (fence) {
      const marker = fence[1]!
      if (fenceChar === null && !inDollarMath && !inBracketMath) {
        fenceChar = marker[0] === '~' ? '~' : '`'
        fenceLen = marker.length
      } else if (fenceChar === marker[0] && marker.length >= fenceLen && trimmed === marker) {
        fenceChar = null
        fenceLen = 0
      }
      continue
    }
    if (fenceChar !== null) {
      continue
    }
    if (trimmed === '$$') {
      inDollarMath = !inDollarMath
    } else if (trimmed.startsWith('\\[') && !trimmed.includes('\\]')) {
      inBracketMath = true
    } else if (inBracketMath && trimmed.includes('\\]')) {
      inBracketMath = false
    }
  }
  flush()
  return blocks.length > 0 ? blocks : [source]
}

export function parseFencedCodeBlock(block: string): ParsedMarkdownChunk | null {
  const nl = block.indexOf('\n')
  const open = OPENING_FENCE.exec(nl === -1 ? block : block.slice(0, nl))
  if (!open || (open[2]![0] === '`' && open[3]!.includes('`'))) {
    return null
  }
  const indent = open[1]!.length
  const fenceChar = open[2]![0]!
  const fenceLen = open[2]!.length
  const lang =
    open[3]!
      .trim()
      .split(/[ \t]+/)[0]
      ?.toLowerCase() ?? ''
  if (nl === -1) {
    return {
      segments: lang === 'math' ? [] : [''],
      startsWithPlainText: false,
      endsWithPlainText: false
    }
  }
  const lines = block.slice(nl + 1).split('\n')
  let end = lines.length
  let closed = false
  for (let i = 0; i < lines.length; i++) {
    const close = CLOSING_FENCE.exec(lines[i]!)
    if (close && close[1]![0] === fenceChar && close[1]!.length >= fenceLen) {
      if (i + 1 < lines.length && lines.slice(i + 1).some((line) => line.trim() !== '')) {
        return null
      }
      end = i
      closed = true
      break
    }
  }
  if (lang === 'math') {
    return { segments: [], startsWithPlainText: false, endsWithPlainText: false }
  }
  if (!closed && end > 0 && lines[end - 1] === '') {
    end -= 1
  }
  const body = lines
    .slice(0, end)
    .map((line) => {
      let strip = 0
      while (strip < indent && line[strip] === ' ') {
        strip += 1
      }
      return line.slice(strip)
    })
    .join('\n')
  return { segments: body ? [body] : [], startsWithPlainText: false, endsWithPlainText: false }
}

export function splitPlainTail(block: string): { prefix: string; tail: string } | null {
  if (/^(?: {4}|\t)/.test(block)) {
    return null
  }
  const effective = block.replace(/ +$/, '')
  if (effective.length <= PLAIN_TAIL_MIN_CHARS) {
    return null
  }
  let plainStart = effective.length
  while (plainStart > 0 && !MARKDOWN_SYNTAX.test(effective[plainStart - 1]!)) {
    plainStart -= 1
  }
  const splitAt = effective.indexOf(' ', plainStart)
  if (splitAt <= 0 || effective.length - splitAt < PLAIN_TAIL_MIN_CHARS) {
    return null
  }
  const prefix = effective.slice(0, splitAt)
  if (prefix.endsWith('\\') || prefix.endsWith(' ') || prefix.endsWith('\t')) {
    return null
  }
  const lastLine = prefix.slice(prefix.lastIndexOf('\n') + 1)
  if (!lastLine.trim() || lastLine.includes('|') || TRAILING_BLOCK_MARKER.test(lastLine)) {
    return null
  }
  return hasBalancedHtml(prefix) ? { prefix, tail: effective.slice(splitAt) } : null
}

export function appendParsedChunkParts(
  groups: string[][],
  chunk: ParsedMarkdownChunk,
  separator: string | null,
  previousEndsPlain: boolean
): boolean {
  const { segments, startsWithPlainText, endsWithPlainText } = chunk
  const lastGroup = groups.at(-1)
  if (segments.length === 0) {
    if (separator === null) {
      return previousEndsPlain
    }
    if (previousEndsPlain && lastGroup) {
      lastGroup.push(separator)
    } else {
      groups.push([separator])
    }
    return true
  }
  if (separator === null) {
    groups.push([segments[0]!])
  } else if (previousEndsPlain && startsWithPlainText && lastGroup) {
    lastGroup.push(separator, segments[0]!)
  } else if (previousEndsPlain && lastGroup) {
    lastGroup.push(separator)
    groups.push([segments[0]!])
  } else if (startsWithPlainText) {
    groups.push([separator, segments[0]!])
  } else {
    groups.push([separator], [segments[0]!])
  }
  for (let i = 1; i < segments.length; i++) {
    groups.push([segments[i]!])
  }
  return endsWithPlainText
}
