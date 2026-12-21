import { htmlStartTagEnd } from './html-start-tag-end'

// Why these: after them a `/` starts a regex literal, not a division.
const REGEX_PRECEDERS = new Set('(,=:[!&|?{};+-*%<>~^')
// Why these keywords: a `/` after an expression-introducing keyword starts a regex literal unless accessed as a property.
const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'typeof',
  'void',
  'delete',
  'in',
  'instanceof',
  'new',
  'yield',
  'await',
  'else',
  'do'
])
const HTML_SCRIPT_CLOSE = /<\/script(?=[\t\n\f\r />])[^>]*>?/gi
const HTML_SCRIPT_NAME = /script[\t\n\f\r />]/iy
const HTML_STYLE_CLOSE = /<\/style(?=[\t\n\f\r />])[^>]*>?/gi
const HTML_STYLE_NAME = /style[\t\n\f\r />]/iy

function isWordChar(code: number): boolean {
  return (
    (code >= 97 && code <= 122) ||
    (code >= 65 && code <= 90) ||
    (code >= 48 && code <= 57) ||
    code === 95 ||
    code === 36
  )
}

function isJsWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\n' || ch === '\t' || ch === '\r' || ch === '\f' || ch === '\v'
}

function skipRegexLiteral(text: string, start: number): number {
  let inClass = false
  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\\' && i + 1 < text.length && text[i + 1] !== '\n' && text[i + 1] !== '\r') {
      i++
    } else if (ch === '\n' || ch === '\r') {
      return i
    } else if (ch === '[') {
      inClass = true
    } else if (ch === ']') {
      inClass = false
    } else if (ch === '/' && !inClass) {
      return i + 1
    }
  }
  return text.length
}

function skipQuotedString(text: string, start: number): number {
  const quote = text[start]
  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\\') {
      i++
      if (text[i] === '\r' && text[i + 1] === '\n') {
        i++
      }
    } else if (ch === quote) {
      return i + 1
    } else if (ch === '\n' || ch === '\r') {
      // Why: a quote/apostrophe in HTML prose must not swallow the rest of the file.
      return i
    }
  }
  return text.length
}

function scanTemplateChunk(text: string, start: number): { next: number; interpolation: boolean } {
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\\') {
      i++
    } else if (ch === '`') {
      return { next: i + 1, interpolation: false }
    } else if (ch === '$' && text[i + 1] === '{') {
      return { next: i + 2, interpolation: true }
    }
  }
  return { next: text.length, interpolation: false }
}

function stripJsComments(source: string): string {
  const kept: string[] = []
  const templateBraceDepths: number[] = []
  let from = 0
  let last = ''
  let canStartRegex = true
  let i = 0

  const consumeTemplateChunk = (start: number): void => {
    const chunk = scanTemplateChunk(source, start)
    i = chunk.next
    if (chunk.interpolation) {
      templateBraceDepths.push(0)
      canStartRegex = true
      last = '{'
    } else {
      canStartRegex = false
      last = '`'
    }
  }

  while (i < source.length) {
    const ch = source[i]!
    const next = source[i + 1]
    if (ch === '/' && (next === '/' || next === '*')) {
      kept.push(source.slice(from, i), ' ')
      const end = next === '/' ? source.indexOf('\n', i) : source.indexOf('*/', i + 2)
      i = end === -1 ? source.length : next === '/' ? end : end + 2
      from = i
      continue
    }
    if (ch === "'" || ch === '"') {
      i = skipQuotedString(source, i)
      canStartRegex = false
      last = ch
      continue
    }
    if (ch === '`') {
      consumeTemplateChunk(i + 1)
      continue
    }
    if (ch === '/' && canStartRegex) {
      i = skipRegexLiteral(source, i)
      canStartRegex = false
      last = '/'
      continue
    }
    if (templateBraceDepths.length > 0 && (ch === '{' || ch === '}')) {
      const top = templateBraceDepths.length - 1
      if (ch === '{') {
        templateBraceDepths[top] += 1
        canStartRegex = true
        last = '{'
        i++
      } else if (templateBraceDepths[top] > 0) {
        templateBraceDepths[top] -= 1
        canStartRegex = true
        last = '}'
        i++
      } else {
        templateBraceDepths.pop()
        consumeTemplateChunk(i + 1)
      }
      continue
    }
    if (isWordChar(ch.charCodeAt(0))) {
      const start = i
      i++
      while (i < source.length && isWordChar(source.charCodeAt(i))) {
        i++
      }
      const word = source.slice(start, i)
      const gluedToNonAscii = start > 0 && source.charCodeAt(start - 1) >= 128
      canStartRegex = last !== '.' && !gluedToNonAscii && REGEX_PRECEDING_KEYWORDS.has(word)
      last = word.at(-1)!
      continue
    }
    if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
      canStartRegex = false
      last = ch
      i += 2
      continue
    }
    if (ch === '/') {
      canStartRegex = true
      last = '/'
      i++
      continue
    }
    if (!isJsWhitespace(ch)) {
      canStartRegex = REGEX_PRECEDERS.has(ch)
      last = ch
    }
    i++
  }
  kept.push(source.slice(from))
  return kept.join('')
}

/**
 * Blanks `//` and `/* *\/` comments so commented-out calls do not count, while keeping strings and
 * regex literals, so a URL's `//` does not end the line. In HTML only `<script>` bodies get this;
 * `<!-- -->` and `<style>` bodies are blanked outside them.
 */
export function stripScriptComments(text: string, html: boolean): string {
  if (!html) {
    return stripJsComments(text)
  }
  const kept: string[] = []
  let from = 0
  let i = 0
  while (i < text.length) {
    const lt = text.indexOf('<', i)
    if (lt === -1) {
      break
    }
    if (text.startsWith('<!--', lt)) {
      kept.push(text.slice(from, lt), ' ')
      const close = text.indexOf('-->', lt + 4)
      if (close === -1) {
        return kept.join('')
      }
      i = close + 3
      from = i
      continue
    }
    const next = text[lt + 1]
    if (next && /[a-z]/i.test(next)) {
      const end = htmlStartTagEnd(text, lt + 1)
      if (end === -1) {
        break
      }
      HTML_SCRIPT_NAME.lastIndex = lt + 1
      const isScript = HTML_SCRIPT_NAME.test(text)
      let isStyle = false
      // Why skip `/>`: in inline SVG `<style/>` is self-closing and must not blank later scripts.
      if (!isScript && text[end - 1] !== '/') {
        HTML_STYLE_NAME.lastIndex = lt + 1
        isStyle = HTML_STYLE_NAME.test(text)
      }
      if (isScript || isStyle) {
        const bodyStart = end + 1
        kept.push(text.slice(from, bodyStart))
        const closePattern = isScript ? HTML_SCRIPT_CLOSE : HTML_STYLE_CLOSE
        closePattern.lastIndex = bodyStart
        const close = closePattern.exec(text)
        const bodyEnd = close ? close.index : text.length
        kept.push(isScript ? stripJsComments(text.slice(bodyStart, bodyEnd)) : ' ')
        if (!close) {
          return kept.join('')
        }
        const afterClose = close.index + close[0].length
        kept.push(text.slice(bodyEnd, afterClose))
        i = afterClose
        from = afterClose
        continue
      }
      i = end + 1
      continue
    }
    i = lt + 1
  }
  kept.push(text.slice(from))
  return kept.join('')
}
