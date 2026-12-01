const LINK_REF_DEF = /^[ \t]{0,3}\[[^\]]+\]:/m
const FENCE_LINE = /^[ \t]{0,3}(`{3,}|~{3,})/
export const OPENING_FENCE = /^( {0,3})(`{3,}|~{3,})([^\r\n]*)$/
export const CLOSING_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/
const MARKDOWN_SYNTAX = /[*_`~[\]()!<>\\&$:=@.#|+\-\t\r\n]/
const RAW_HTML_TAGS = new Set(['script', 'style', 'pre', 'textarea', 'title', 'table'])
const HTML_TAG_SCAN = /<\/([a-z][a-z0-9-]*)\s*>|<([a-z][a-z0-9-]*)\b[^>]*>/i
export type ParsedMarkdownChunk = {
  readonly segments: readonly string[]
  readonly startsWithPlainText: boolean
  readonly endsWithPlainText: boolean
}
export const isPurePlainParagraph = (block: string): boolean => !MARKDOWN_SYNTAX.test(block)
export function stripFenceIndent(line: string, indent: number): string {
  let strip = 0
  while (strip < indent && line[strip] === ' ') {
    strip += 1
  }
  return line.slice(strip)
}
type RawHtmlState = { inComment: boolean; rawTag: string | null; openAngle: boolean }
function advanceRawHtmlLine(state: RawHtmlState, line: string): void {
  if (!state.inComment && !state.openAngle && state.rawTag === null && !line.includes('<')) {
    return
  }
  let i = 0
  while (i < line.length) {
    if (state.inComment || state.openAngle) {
      const marker = state.inComment ? '-->' : '>'
      const closeAt = line.indexOf(marker, i)
      if (closeAt === -1) {
        return
      }
      state.inComment = false
      state.openAngle = false
      i = closeAt + marker.length
      continue
    }
    const lt = line.indexOf('<', i)
    if (lt === -1) {
      return
    }
    if (line.startsWith('<!--', lt)) {
      state.inComment = true
      i = lt + 4
      continue
    }
    const gt = line.indexOf('>', lt + 1)
    if (gt === -1) {
      const next = line[lt + 1]
      state.openAngle = next === '/' || Boolean(next && /[A-Za-z]/.test(next))
      return
    }
    const tagSlice = line.slice(lt, gt + 1)
    const match = HTML_TAG_SCAN.exec(tagSlice)
    if (match?.[1] && state.rawTag === match[1].toLowerCase()) {
      state.rawTag = null
    } else if (
      match?.[2] &&
      state.rawTag === null &&
      RAW_HTML_TAGS.has(match[2].toLowerCase()) &&
      !tagSlice.endsWith('/>')
    ) {
      state.rawTag = match[2].toLowerCase()
    }
    i = gt + 1
  }
}
/** Splits source into independently parseable top-level blocks in strict O(source.length). */
export function splitStableMarkdownBlocks(source: string): string[] {
  if (!source.includes('\n\n') || LINK_REF_DEF.test(source)) {
    return [source]
  }
  const blocks: string[] = []
  let fenceChar: '`' | '~' | null = null
  let fenceLen = 0
  let inDollarMath = false
  let inBracketMath = false
  const html: RawHtmlState = { inComment: false, rawTag: null, openAngle: false }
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
      !fenceChar &&
      !inDollarMath &&
      !inBracketMath &&
      !html.inComment &&
      !html.openAngle &&
      !html.rawTag &&
      !trimmed &&
      current.length
    ) {
      flush()
      continue
    }
    current.push(line)
    const fence = FENCE_LINE.exec(line)
    if (fence) {
      const m = fence[1]!
      if (!fenceChar && !inDollarMath && !inBracketMath && !html.inComment) {
        fenceChar = m[0] === '~' ? '~' : '`'
        fenceLen = m.length
      } else if (fenceChar === m[0] && m.length >= fenceLen && trimmed === m) {
        fenceChar = null
        fenceLen = 0
      }
      continue
    }
    if (fenceChar) {
      continue
    }
    if (trimmed === '$$') {
      inDollarMath = !inDollarMath
    } else if (trimmed.startsWith('\\[') && !trimmed.includes('\\]')) {
      inBracketMath = true
    } else if (inBracketMath && trimmed.includes('\\]')) {
      inBracketMath = false
    } else if (!inDollarMath && !inBracketMath) {
      advanceRawHtmlLine(html, line)
    }
  }
  flush()
  return blocks.length > 0 ? blocks : [source]
}
export function readFindFenceOpen(line: string) {
  const open = OPENING_FENCE.exec(line)
  if (!open || (open[2]![0] === '`' && open[3]!.includes('`'))) {
    return null
  }
  return {
    char: open[2]![0] === '`' ? '`' : '~',
    len: open[2]!.length,
    indent: open[1]!.length,
    isMath: open[3]!.trim().split(/[ \t]+/, 1)[0] === 'math',
    started: false
  }
}
export function parseFencedCodeBlock(block: string): ParsedMarkdownChunk | null {
  const nl = block.indexOf('\n')
  const open = readFindFenceOpen(nl === -1 ? block : block.slice(0, nl))
  if (!open) {
    return null
  }
  const { char: fenceChar, len: fenceLen, indent, isMath } = open
  if (nl === -1) {
    return { segments: isMath ? [] : [''], startsWithPlainText: false, endsWithPlainText: false }
  }
  const lines = block.slice(nl + 1).split('\n')
  let end = lines.length
  let closed = false
  for (let i = 0; i < lines.length; i++) {
    const close = CLOSING_FENCE.exec(lines[i]!)
    if (close && close[1]![0] === fenceChar && close[1]!.length >= fenceLen) {
      if (i + 1 < lines.length && lines.slice(i + 1).some((l) => l.trim() !== '')) {
        return null
      }
      end = i
      closed = true
      break
    }
  }
  if (isMath) {
    return { segments: [], startsWithPlainText: false, endsWithPlainText: false }
  }
  if (!closed && end > 0 && lines[end - 1] === '') {
    end -= 1
  }
  const body = lines
    .slice(0, end)
    .map((l) => stripFenceIndent(l, indent))
    .join('\n')
  return { segments: body ? [body] : [], startsWithPlainText: false, endsWithPlainText: false }
}
