const HTML_TOKEN = /<!--(?:>|->)?|-->|<(\/?)(code|pre)(?=[\s>])[^>]*>/giu

const blankPreservingNewlines = (span: string): string => span.replace(/[^\r\n]/g, ' ')

/** Blanks HTML `<code>`, `<pre>` and `<!-- ... -->` spans in place, keeping every offset intact. */
export function blankHtmlCodeAndComments(text: string): string {
  if (!text.includes('<') || !text.includes('@')) {
    return text
  }
  let result = ''
  let cursor = 0
  let openTag: string | null = null
  let depth = 0
  let start = 0
  for (const match of text.matchAll(HTML_TOKEN)) {
    const token = match[0]
    const end = match.index + token.length
    if (openTag === 'comment') {
      if (token === '-->') {
        result += text.slice(cursor, start) + blankPreservingNewlines(text.slice(start, end))
        cursor = end
        openTag = null
      }
      continue
    }
    if (token.startsWith('<!--')) {
      if (openTag === null && token === '<!--') {
        openTag = 'comment'
        start = match.index
      }
      continue
    }
    if (token === '-->') {
      continue
    }
    const closing = match[1] === '/'
    const tag = match[2].toLowerCase()
    if (!closing) {
      if (openTag === null) {
        openTag = tag
        start = match.index
        depth = 1
      } else if (openTag === tag) {
        depth += 1
      }
    } else if (openTag === tag) {
      depth -= 1
      if (depth === 0) {
        result += text.slice(cursor, start) + blankPreservingNewlines(text.slice(start, end))
        cursor = end
        openTag = null
      }
    }
  }
  if (openTag === 'comment') {
    result += text.slice(cursor, start) + blankPreservingNewlines(text.slice(start))
    cursor = text.length
  }
  return cursor === 0 ? text : result + text.slice(cursor)
}
