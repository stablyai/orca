import { htmlStartTagEnd } from './html-start-tag-end'

// Why these: after them a `/` starts a regex literal, not a division.
const REGEX_PRECEDERS = new Set('(,=:[!&|?{};+-*%<>~^')
const HTML_SCRIPT_CLOSE = /<\/script(?=[\t\n\f\r />])[^>]*>?/gi
const HTML_SCRIPT_NAME = /script[\t\n\f\r />]/iy
const HTML_STYLE_CLOSE = /<\/style(?=[\t\n\f\r />])[^>]*>?/gi
const HTML_STYLE_NAME = /style[\t\n\f\r />]/iy

function skipRegexLiteral(text: string, start: number): number {
  let inClass = false
  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\\') {
      i++
    } else if (ch === '\n') {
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

function skipString(text: string, start: number): number {
  const quote = text[start]
  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\\') {
      i++
    } else if (ch === quote) {
      return i + 1
    } else if (ch === '\n' && quote !== '`') {
      // Why: a quote/apostrophe in HTML prose must not swallow the rest of the file.
      return i
    }
  }
  return text.length
}

/** A static import or export may name a quoted module, but never lives inside a template. */
export function stripModuleCommentsAndTemplates(source: string): string {
  return stripJsComments(source, true)
}

function stripJsComments(source: string, omitTemplates = false): string {
  const kept: string[] = []
  let from = 0
  let last = ''
  let i = 0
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
    if (ch === "'" || ch === '"' || ch === '`') {
      const end = skipString(source, i)
      if (omitTemplates && ch === '`') {
        kept.push(source.slice(from, i), '``')
        from = end
      }
      i = end
      last = ch
      continue
    }
    if (ch === '/' && (last === '' || REGEX_PRECEDERS.has(last))) {
      i = skipRegexLiteral(source, i)
      last = '/'
      continue
    }
    if (ch !== ' ' && ch !== '\n' && ch !== '\t' && ch !== '\r') {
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
