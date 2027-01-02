import { maskQuotedGlobMarks } from './markdown-glob-stars'
import {
  classifyDelimiter,
  execAt,
  findDunderEnd,
  indexCodeSpans,
  matchAngleToken,
  matchDelimiters,
  resolveDelimiters,
  type DelimToken,
  type InlineToken
} from './markdown-plain-delimiters'

// Not all CommonMark punctuation: `\@ \/ \: \, \^` etc. are likelier paths, regex or TeX here.
const ESCAPABLE_ASCII_PUNCT = new Set('\\`*_{}[]()#+-.!~|<>$%&'.split(''))
const WHITESPACE = /\s/
const ASCII_ALNUM = /[A-Za-z0-9]/
const BARE_URL = /https?:\/\/[^\s<>()[\]]*/iy
const URL_END = /[\s<>]/
const URL_PARAMETERS = /[?=#]/
const URL_ARRAY_VALUE = /(?:\[[^\s<>[\]]*\])+[=&*]/y
const WINDOWS_PATH = /(?:[A-Za-z]:\\|\\\\[A-Za-z0-9._-]+\\)[^\s<>()]*/y
const TRUNCATED_URL_TAIL = /^(?:https?:\/\/|mailto:)[^\s)]*$/i
const FLATTENED_FENCE_LANG = /([a-z][a-z0-9_+.#-]{0,23})(?:\s+|$)/iy

// Common fenced code block info tags so flattened single-line summaries drop ` ```ts ` without eating real code.
const KNOWN_FENCE_LANGUAGES = new Set(
  'astro bash c cmake console cpp cs csharp css csv dart diff dockerfile elixir env fish go graphql hcl html http ini java javascript js json jsonc jsx kotlin latex log lua make makefile markdown md mermaid nix objc output perl php plaintext powershell prisma proto protobuf ps1 py python r rb regex rs ruby rust scala scss sh shell solidity sql svelte swift terraform tex text toml ts tsx txt typescript vue xml yaml yml zig zsh'.split(
    ' '
  )
)

/** A label holding brackets of its own stores its close bitwise-inverted. */
const closeIndexOf = (rawClose: number) => (rawClose < 0 ? ~rawClose : rawClose)

type ParenMeta = { close: number; afterSpace: number; angle: boolean }
type ParenFrame = { open: number; content: boolean; space: number; afterSpace: number }
function scanRunEnd(text: string, start: number, ch: string): number {
  let end = start
  while (end < text.length && text[end] === ch) {
    end += 1
  }
  return end
}

/** Trailing marks belong to the address only when brackets follow; `_(` may start prose. */
function urlTailStart(text: string, start: number): number {
  let end = start
  while (end < text.length && '*_~'.includes(text[end])) {
    end += 1
  }
  return text[end] === '[' ? end : start
}

/** Windows paths/globs (`C:\repo\*.ts`, `\\server\share`) and bare URLs stay verbatim. */
function literalAt(text: string, index: number, prevCh: string): string {
  const ch = text[index]
  const startsWindowsPath =
    (ch === '\\' && text[index + 1] === '\\' && (!prevCh || /[\s(*_~"'[=,:]/.test(prevCh))) ||
    (text[index + 1] === ':' && text[index + 2] === '\\' && !ASCII_ALNUM.test(prevCh))
  if (startsWindowsPath) {
    return trimTrailingEmphasisMarks(execAt(WINDOWS_PATH, text, index)?.[0] ?? '')
  }
  if ((ch === 'h' || ch === 'H') && !ASCII_ALNUM.test(prevCh)) {
    return trimTrailingEmphasisMarks(execAt(BARE_URL, text, index)?.[0] ?? '')
  }
  return ''
}

// Shield references in query arrays, IPv6 and balanced paths without swallowing adjacent Markdown.
function literalTailEnd(text: string, start: number): number {
  if (text[start] !== '[' && text[start] !== '(') {
    return start
  }
  let parens = 0
  let brackets = 0
  let end = start
  for (; end < text.length; end += 1) {
    const ch = text[end]
    if (URL_END.test(ch) || (ch === ')' && !parens) || (ch === ']' && !brackets)) {
      break
    }
    parens += ch === '(' ? 1 : ch === ')' ? -1 : 0
    brackets += ch === '[' ? 1 : ch === ']' ? -1 : 0
  }
  return end
}

// Slack labels are already plain text. Decode only references outside literal spans and addresses.
function decodeSlackLabel(label: string): string {
  if (!label.includes('&')) {
    return label
  }
  const code = indexCodeSpans(label)
  const parts: string[] = []
  let start = 0
  for (let i = 0; i < label.length;) {
    const literal = literalAt(label, i, label[i - 1] ?? '')
    if (literal) {
      i = literalTailEnd(label, i + literal.length)
      continue
    }
    const entity = label[i] === '&' ? matchAngleToken(label, i, -1) : null
    if (entity) {
      parts.push(label.slice(start, i), entity.replacement)
      i = entity.end
      start = i
    } else {
      i = code.get(i) ?? i + (label[i] === '\\' ? 2 : 1)
    }
  }
  return parts.join('') + label.slice(start)
}

function codeSpanText(code: string, fenceLength: number, isWholeSource: boolean): string {
  if (fenceLength >= 3) {
    // Flattened multiline fences had `\n``` ` -> trailing space before closer; keep tight inline ` ```go build``` `.
    return code.endsWith(' ') && !isWholeSource ? stripFenceLang(code) : code.trim()
  }
  return code[0] === ' ' && code.at(-1) === ' ' && /[^ ]/.test(code) ? code.slice(1, -1) : code
}

/** Whether an unmatched backtick run is text; a lone opening one before a word is a cut-off code mark. */
function keepsUnclosedBackticks(runLength: number, prevCh: string, next: string): boolean {
  return (
    runLength !== 1 || (prevCh !== '' && !/[\s(]/.test(prevCh)) || !next || WHITESPACE.test(next)
  )
}

/** Where the link or image whose label opens at `openBracket` ends, or -1 when it is plain text. */
export function linkEndOf(
  text: string,
  openBracket: number,
  rawClose: number,
  { closeBracket, parenMeta }: ReturnType<typeof precomputeLinks>,
  lastStopIndex: number,
  refDefs: ReadonlySet<string> | undefined
): number {
  const labelClose = closeIndexOf(rawClose)
  const nextCh = text[labelClose + 1]
  if (nextCh === '(') {
    const meta = parenMeta.get(labelClose + 1)
    if (meta) {
      return meta.angle || meta.afterSpace === -1 || `"'(`.includes(text[meta.afterSpace])
        ? meta.close + 1
        : -1
    }
    const isCutOffUrl =
      labelClose + 2 > lastStopIndex && TRUNCATED_URL_TAIL.test(text.slice(labelClose + 2))
    return isCutOffUrl ? text.length : -1
  }
  if (!refDefs?.size) {
    return -1
  }
  const refClose = nextCh === '[' ? closeBracket.get(labelClose + 1) : labelClose
  // `LINK_REF_DEF` keys cannot contain `]`, so only flat brackets (non-negative close) can match.
  if (refClose === undefined || refClose < 0) {
    return -1
  }
  // `[guide]` and `[guide][]` name their definition themselves; `[^1]` is a footnote mark.
  const reusesLabel = refClose <= labelClose + 2
  if (reusesLabel && (rawClose < 0 || text[openBracket + 1] === '^')) {
    return -1
  }
  const refText = reusesLabel
    ? text.slice(openBracket + 1, labelClose)
    : text.slice(labelClose + 2, refClose)
  return refDefs.has(refText.trim().toLowerCase()) ? refClose + 1 : -1
}

/** Skips a mid-line ATX heading mark (`##`..`######`); -1 when the hashes are text. */
function headingMarkEnd(text: string, index: number): number {
  const hashEnd = scanRunEnd(text, index, '#')
  const count = hashEnd - index
  if (count < 2 || count > 6 || hashEnd >= text.length || !WHITESPACE.test(text[hashEnd])) {
    return -1
  }
  let end = hashEnd + 1
  while (end < text.length && WHITESPACE.test(text[end])) {
    end += 1
  }
  return end
}

export function stripInlineMarkdown(
  source: string,
  refDefs?: ReadonlySet<string>,
  depth = 0,
  isWholeSource = false
): string {
  return source
    ? resolveDelimiters(inlineTokens(source, refDefs, depth, undefined, isWholeSource))
    : ''
}

/** End of the outermost code or emphasis span crossing a proposed cut, or zero. */
export function inlineMarkdownSpanEnd(source: string, cut: number): number {
  const spans = indexCodeSpans(source)
  let codeEnd = 0
  for (const [start, end] of spans) {
    if (start >= cut) {
      break
    }
    if (end > cut) {
      codeEnd = end
    }
  }
  const emphasisEnd = matchDelimiters(inlineTokens(source, undefined, 0, spans), cut)
  return Math.max(codeEnd, emphasisEnd)
}

function inlineTokens(
  source: string,
  refDefs?: ReadonlySet<string>,
  depth = 0,
  spans?: ReadonlyMap<number, number>,
  isWholeSource = false
): InlineToken[] {
  // Soft line breaks arrive as `\n`; only angle link destinations need them (CommonMark forbids them inside).
  const text = source.includes('\n') ? source.split('\n').join(' ') : source
  const codeSpans = spans ?? indexCodeSpans(text)
  const lastCommentClose = text.includes('<!--') ? text.lastIndexOf('-->') : -1
  const links = precomputeLinks(text, source, codeSpans, Boolean(refDefs?.size))
  const { closeBracket } = links
  let lastStopIndex = isWholeSource
    ? text.length
    : closeBracket.size > 0
      ? text.lastIndexOf(')')
      : -1
  for (let i = text.length - 1; closeBracket.size > 0 && i > lastStopIndex; i -= 1) {
    if (WHITESPACE.test(text[i])) {
      lastStopIndex = i
      break
    }
  }
  const markup = maskQuotedGlobMarks(source)
  const tokens: InlineToken[] = []
  let literalStart = 0
  let literalEnd = 0
  let inQuery = false
  let pending: DelimToken['literal']

  function pushAngle(index: number): number {
    if (text[index] === '&' && index < literalEnd && !pending) {
      return index
    }
    const angle = matchAngleToken(text, index, lastCommentClose)
    if (!angle) {
      return index
    }
    if (pending && index < literalEnd) {
      // A query separator after a wildcard still belongs to the URL.
      if (
        !inQuery ||
        angle.replacement !== '&' ||
        (angle.end >= literalEnd && text[index - 1] !== ';')
      ) {
        pending.deferred.push({ index: tokens.length, value: angle.replacement })
      }
      tokens.push(text.slice(index, angle.end))
    } else {
      tokens.push(angle.slackLabel ? decodeSlackLabel(angle.replacement) : angle.replacement)
    }
    return angle.end
  }

  function pushDelimiter(index: number, ch: '*' | '_' | '~'): number {
    const runEnd = scanRunEnd(text, index, ch)
    if (ch === '_' && runEnd - index === 2) {
      const dunderEnd = findDunderEnd(text, index)
      if (dunderEnd !== -1) {
        tokens.push(text.slice(index, dunderEnd))
        return dunderEnd
      }
    }
    // `?a=*[0]=1` is a wildcard, not a mark closing the address.
    const isWildcard =
      index < literalEnd &&
      text[index - 1] === '=' &&
      execAt(URL_ARRAY_VALUE, text, runEnd) !== null
    const marker: DelimToken | null = isWildcard ? null : classifyDelimiter(text, index, runEnd, ch)
    if (marker && index < literalEnd) {
      if (
        marker.canClose &&
        (text[runEnd] === '(' || text[runEnd] === '[') &&
        text[index - 1] !== '='
      ) {
        inQuery = false
      }
      pending ??= { start: literalStart, deferred: [] }
      marker.literal = pending
    }
    tokens.push(marker ?? text.slice(index, runEnd))
    return runEnd
  }

  for (let index = 0; index < text.length;) {
    const ch = text[index]
    const prevCh = text[index - 1] ?? ''
    const literal = literalAt(text, index, prevCh)
    if (literal) {
      tokens.push(literal)
      pending = undefined
      index += literal.length
      if (index >= literalEnd) {
        literalStart = index - literal.length
        literalEnd = literalTailEnd(text, urlTailStart(text, index))
        inQuery = false
      }
      inQuery ||= index < literalEnd && URL_PARAMETERS.test(literal)
      continue
    }
    if (ch === '\\' && index + 1 < text.length && ESCAPABLE_ASCII_PUNCT.has(text[index + 1])) {
      tokens.push(text[index + 1])
      index += 2
      continue
    }
    if (ch === '`') {
      const runEnd = scanRunEnd(text, index, '`')
      const runLen = runEnd - index
      const spanEnd = codeSpans.get(index)
      if (spanEnd !== undefined) {
        tokens.push(codeSpanText(text.slice(runEnd, spanEnd - runLen), runLen, isWholeSource))
        index = spanEnd
        continue
      }
      if (runLen >= 3 && !isWholeSource) {
        tokens.push(stripFenceLang(text.slice(runEnd)))
        break
      }
      if (isWholeSource || keepsUnclosedBackticks(runLen, prevCh, text[runEnd] ?? '')) {
        tokens.push(text.slice(index, runEnd))
      }
      index = runEnd
      continue
    }
    if ((ch === '!' && text[index + 1] === '[') || ch === '[') {
      const openBracket = ch === '!' ? index + 1 : index
      const rawClose = closeBracket.get(openBracket)
      if (rawClose !== undefined) {
        const linkEnd = linkEndOf(text, openBracket, rawClose, links, lastStopIndex, refDefs)
        const isInsideUrl = linkEnd <= literalEnd
        // A link inside a bare URL belongs to it, unless an emphasis mark may have ended it.
        if (linkEnd !== -1 && (!isInsideUrl || pending)) {
          const labelClose = closeIndexOf(rawClose)
          const label =
            depth < 8
              ? stripInlineMarkdown(
                  source.slice(openBracket + 1, labelClose),
                  refDefs,
                  depth + 1,
                  isWholeSource
                )
              : text.slice(openBracket + 1, labelClose)
          if (pending && isInsideUrl) {
            pending.deferred.push({ index: tokens.length, value: label })
            tokens.push(text.slice(index, linkEnd))
          } else {
            tokens.push(label)
          }
          index = linkEnd
          continue
        }
      }
    }
    if (index < literalEnd && URL_PARAMETERS.test(ch)) {
      inQuery = true
    }
    if (ch === '<' || ch === '&') {
      const end = pushAngle(index)
      if (end !== index) {
        index = end
        continue
      }
    }
    // Flattened summaries turn `\n## Heading` into ` ## Heading`; drop the marks.
    if (!isWholeSource && ch === '#' && prevCh && WHITESPACE.test(prevCh)) {
      const headingEnd = headingMarkEnd(text, index)
      if (headingEnd !== -1) {
        index = headingEnd
        continue
      }
    }
    if ((ch === '*' || ch === '_' || ch === '~') && markup[index] === ch) {
      index = pushDelimiter(index, ch)
      continue
    }
    tokens.push(ch)
    index += 1
  }
  return tokens
}

function trimTrailingEmphasisMarks(value: string): string {
  let end = value.length
  while (end > 0 && ',.;:!?\'"]'.includes(value[end - 1])) {
    end -= 1
  }
  const punctStart = end
  while (end > 0 && '*_~'.includes(value[end - 1])) {
    end -= 1
  }
  return end < punctStart ? value.slice(0, end) : value
}

export function precomputeLinks(
  text: string,
  source: string,
  codeSpans: ReadonlyMap<number, number>,
  hasRef: boolean
) {
  const closeBracket = new Map<number, number>()
  const parenMeta = new Map<number, ParenMeta>()
  if (!text.includes('[') || (!text.includes('(') && !hasRef)) {
    return { closeBracket, parenMeta }
  }
  const bracketStack: { open: number; flat: boolean }[] = []
  const parenStack: ParenFrame[] = []
  let labelClose = -1
  for (let index = 0; index < text.length;) {
    const ch = text[index]
    const topParen = parenStack.at(-1)
    if (topParen && ch !== ')' && !WHITESPACE.test(ch)) {
      topParen.content = true
      if (topParen.space !== -1 && topParen.afterSpace === -1) {
        topParen.afterSpace = index
      }
    }
    const spanEnd = ch === '\\' && index + 1 < text.length ? index + 2 : codeSpans.get(index)
    if (spanEnd !== undefined) {
      index = spanEnd
      continue
    }
    if (ch === '[') {
      const parent = bracketStack.at(-1)
      if (parent) {
        parent.flat = false
      }
      bracketStack.push({ open: index, flat: true })
    } else if (ch === ']') {
      const frame = bracketStack.pop()
      if (frame) {
        closeBracket.set(frame.open, frame.flat ? index : ~index)
        labelClose = index
      }
    } else if (ch === '(') {
      if (labelClose === index - 1 && text[index + 1] === '<') {
        let j = index + 2
        while (j < text.length && text[j] !== '>' && text[j] !== '<' && source[j] !== '\n') {
          j += 1
        }
        const close = text[j] === '>' ? scanRunEnd(text, j + 1, ' ') : -1
        if (close !== -1 && text[close] === ')') {
          parenMeta.set(index, { close, afterSpace: -1, angle: true })
          index = close + 1
          continue
        }
      }
      parenStack.push({ open: index, content: false, space: -1, afterSpace: -1 })
    } else if (ch === ')') {
      const frame = parenStack.pop()
      if (frame) {
        parenMeta.set(frame.open, { close: index, afterSpace: frame.afterSpace, angle: false })
        const parent = parenStack.at(-1)
        if (parent && parent.space === -1 && frame.space !== -1) {
          parent.space = frame.space
          parent.afterSpace = frame.afterSpace
        }
      }
    } else if (topParen?.content && topParen.space === -1 && WHITESPACE.test(ch)) {
      topParen.space = index
    }
    index += 1
  }
  return { closeBracket, parenMeta }
}

export function fenceLanguageEnd(text: string, start: number, attached = false): number {
  const match = execAt(FLATTENED_FENCE_LANG, text, start)
  return match && (attached || KNOWN_FENCE_LANGUAGES.has(match[1].toLowerCase()))
    ? start + match[0].length
    : start
}

function stripFenceLang(content: string): string {
  return content.slice(fenceLanguageEnd(content, 0)).trim()
}
