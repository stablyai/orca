import {
  classifyDelimiter,
  findDunderEnd,
  indexCodeSpans,
  resolveDelimiters,
  type InlineToken
} from './markdown-plain-delimiters'

// Not all CommonMark punctuation: `\@ \/ \: \, \^` etc. are likelier paths, regex or TeX here.
const ESCAPABLE_ASCII_PUNCT = new Set('\\`*_{}[]()#+-.!~|<>$%&'.split(''))
const WHITESPACE = /\s/
const ASCII_ALNUM = /[A-Za-z0-9]/
const BR_TAG = /<br\s*\/?>/iy
const AUTOLINK = /<((?:https?:\/\/|mailto:)[^\s<>]+)>/iy
const SLACK_LABELED_LINK = /<(?:https?:\/\/|mailto:)[^\s<>|]+\|([^<>]+)>/iy
const BARE_URL = /https?:\/\/[^\s<>()[\]]+/iy
const WINDOWS_PATH = /(?:[A-Za-z]:\\|\\\\[A-Za-z0-9._-]+\\)[^\s<>()]*/y
const TRUNCATED_URL_TAIL = /^(?:https?:\/\/|mailto:)[^\s)]*$/i
const FLATTENED_FENCE_LANG = /^([a-z][a-z0-9_+.#-]{0,23})(?:\s+|$)/i

// Common fenced code block info tags so flattened single-line summaries drop ` ```ts ` without eating real code.
const KNOWN_FENCE_LANGUAGES = new Set(
  'astro bash c cmake console cpp cs csharp css csv dart diff dockerfile elixir env fish go graphql hcl html http ini java javascript js json jsonc jsx kotlin latex log lua make makefile markdown md mermaid nix objc output perl php plaintext powershell prisma proto protobuf ps1 py python r rb regex rs ruby rust scala scss sh shell solidity sql svelte swift terraform tex text toml ts tsx txt typescript vue xml yaml yml zig zsh'.split(
    ' '
  )
)

type ParenMeta = { close: number; afterSpace: number; angle: boolean }
type ParenFrame = { open: number; content: boolean; space: number; afterSpace: number }
function execAt(regex: RegExp, text: string, index: number): RegExpExecArray | null {
  regex.lastIndex = index
  return regex.exec(text)
}
function scanRunEnd(text: string, start: number, ch: string): number {
  let end = start
  while (end < text.length && text[end] === ch) {
    end += 1
  }
  return end
}

export function stripInlineMarkdown(source: string, refDefs?: ReadonlySet<string>, depth = 0) {
  if (!source) {
    return ''
  }
  // Soft line breaks arrive as `\n`; only angle link destinations need them (CommonMark forbids them inside).
  const text = source.includes('\n') ? source.split('\n').join(' ') : source
  const codeSpans = indexCodeSpans(text)
  const { closeBracket, parenMeta } = precomputeLinks(
    text,
    source,
    codeSpans,
    Boolean(refDefs?.size)
  )
  let lastStopIndex = closeBracket.size > 0 ? text.lastIndexOf(')') : -1
  for (let i = text.length - 1; closeBracket.size > 0 && i > lastStopIndex; i -= 1) {
    if (WHITESPACE.test(text[i])) {
      lastStopIndex = i
      break
    }
  }
  const tokens: InlineToken[] = []
  for (let index = 0; index < text.length;) {
    const ch = text[index]

    // Keep Windows paths/globs (`C:\repo\*.ts`, `\\server\share`) and bare URLs verbatim before escaping/delimiters.
    const prevCh = text[index - 1] ?? ''
    const isWin =
      (ch === '\\' && text[index + 1] === '\\' && (!prevCh || /[\s(*_~"'[=,:]/.test(prevCh))) ||
      (text[index + 1] === ':' && text[index + 2] === '\\' && !ASCII_ALNUM.test(prevCh))
    const literalRegex = isWin
      ? WINDOWS_PATH
      : (ch === 'h' || ch === 'H') && !ASCII_ALNUM.test(prevCh)
        ? BARE_URL
        : null
    if (literalRegex) {
      const literal = trimTrailingEmphasisMarks(execAt(literalRegex, text, index)?.[0] ?? '')
      if (literal) {
        tokens.push(literal)
        index += literal.length
        continue
      }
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
        let code = text.slice(runEnd, spanEnd - runLen)
        if (runLen >= 3) {
          // Flattened multiline fences had `\n``` ` -> trailing space before closer; keep tight inline ` ```go build``` `.
          code = code.endsWith(' ') ? stripFenceLang(code) : code.trim()
        } else if (code[0] === ' ' && code.at(-1) === ' ' && /[^ ]/.test(code)) {
          code = code.slice(1, -1)
        }
        tokens.push(code)
        index = spanEnd
        continue
      }
      if (runLen >= 3) {
        tokens.push(stripFenceLang(text.slice(runEnd)))
        break
      }
      const next = text[runEnd] ?? ''
      if (runLen !== 1 || (prevCh && !/[\s(]/.test(prevCh)) || !next || WHITESPACE.test(next)) {
        tokens.push(text.slice(index, runEnd))
      }
      index = runEnd
      continue
    }
    if ((ch === '!' && text[index + 1] === '[') || ch === '[') {
      const openBracket = ch === '!' ? index + 1 : index
      const rawClose = closeBracket.get(openBracket)
      if (rawClose !== undefined) {
        const closeIdx = rawClose < 0 ? ~rawClose : rawClose
        const nextCh = text[closeIdx + 1]
        let linkEnd = -1
        if (nextCh === '(') {
          const meta = parenMeta.get(closeIdx + 1)
          if (
            meta &&
            (meta.angle || meta.afterSpace === -1 || `"'(`.includes(text[meta.afterSpace]))
          ) {
            linkEnd = meta.close + 1
          } else if (
            !meta &&
            closeIdx + 2 > lastStopIndex &&
            TRUNCATED_URL_TAIL.test(text.slice(closeIdx + 2))
          ) {
            linkEnd = text.length
          }
        } else if (refDefs?.size && nextCh === '[') {
          const rawRefClose = closeBracket.get(closeIdx + 1)
          // `LINK_REF_DEF` keys cannot contain `]`, so only flat brackets (non-negative close) can match.
          if (
            rawRefClose !== undefined &&
            rawRefClose >= 0 &&
            (rawRefClose > closeIdx + 2 || rawClose >= 0)
          ) {
            const refText =
              rawRefClose === closeIdx + 2
                ? text.slice(openBracket + 1, closeIdx)
                : text.slice(closeIdx + 2, rawRefClose)
            if (refDefs.has(refText.trim().toLowerCase())) {
              linkEnd = rawRefClose + 1
            }
          }
        }
        if (linkEnd !== -1) {
          tokens.push(
            depth < 8
              ? stripInlineMarkdown(source.slice(openBracket + 1, closeIdx), refDefs, depth + 1)
              : text.slice(openBracket + 1, closeIdx)
          )
          index = linkEnd
          continue
        }
      }
    }
    if (ch === '<') {
      const match =
        execAt(BR_TAG, text, index) ??
        execAt(SLACK_LABELED_LINK, text, index) ??
        execAt(AUTOLINK, text, index)
      if (match) {
        tokens.push(match[1] !== undefined ? match[1].trim() : ' ')
        index += match[0].length
        continue
      }
    }
    // Flattened summaries turn `\n## Heading` into ` ## Heading`; drop mid-line ATX heading marks (`##`..`######`).
    if (ch === '#' && prevCh && WHITESPACE.test(prevCh)) {
      const hashEnd = scanRunEnd(text, index, '#')
      const count = hashEnd - index
      if (count >= 2 && count <= 6 && hashEnd < text.length && WHITESPACE.test(text[hashEnd])) {
        index = hashEnd + 1
        while (index < text.length && WHITESPACE.test(text[index])) {
          index += 1
        }
        continue
      }
    }
    if (ch === '*' || ch === '_' || ch === '~') {
      const runEnd = scanRunEnd(text, index, ch)
      if (ch === '_' && runEnd - index === 2) {
        const dunderEnd = findDunderEnd(text, index)
        if (dunderEnd !== -1) {
          tokens.push(text.slice(index, dunderEnd))
          index = dunderEnd
          continue
        }
      }
      tokens.push(classifyDelimiter(text, index, runEnd, ch) ?? text.slice(index, runEnd))
      index = runEnd
      continue
    }
    tokens.push(ch)
    index += 1
  }
  return resolveDelimiters(tokens)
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

function precomputeLinks(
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
  const titleFail = new Map<string, number>()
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
        let close = text[j] === '>' ? scanRunEnd(text, j + 1, ' ') : -1
        const quote = close > j + 1 ? text[close] : ''
        if (quote === '"' || quote === "'" || quote === '(') {
          const endQuote = quote === '(' ? ')' : quote
          let k = close < (titleFail.get(quote) ?? -1) ? -1 : close + 1
          while (
            k !== -1 &&
            k < text.length &&
            text[k] !== endQuote &&
            (quote !== '(' || text[k] !== '(')
          ) {
            k += text[k] === '\\' && k + 1 < text.length ? 2 : 1
          }
          close = k !== -1 && text[k] === endQuote ? scanRunEnd(text, k + 1, ' ') : -1
          if (k !== -1 && (close === -1 || text[close] !== ')')) {
            titleFail.set(quote, k)
          }
        }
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

function stripFenceLang(content: string): string {
  const m = FLATTENED_FENCE_LANG.exec(content)
  return (
    m && KNOWN_FENCE_LANGUAGES.has(m[1].toLowerCase()) ? content.slice(m[0].length) : content
  ).trim()
}
