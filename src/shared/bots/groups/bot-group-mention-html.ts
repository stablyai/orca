const blankPreservingNewlines = (span: string): string => span.replace(/[^\r\n]/g, ' ')

function isEscaped(text: string, index: number): boolean {
  let slashes = 0
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i -= 1) {
    slashes += 1
  }
  return slashes % 2 === 1
}

/** Scans an HTML tag from `<` at `start`, stopping at unquoted `<` so incomplete tags stay O(n). */
function scanHtmlTag(
  text: string,
  start: number
): { end: number; name: string; closing: boolean } | null {
  let i = start + 1
  const closing = text[i] === '/'
  if (closing) {
    i += 1
  }
  const nameStart = i
  while (i < text.length && /[A-Za-z0-9-]/.test(text[i])) {
    i += 1
  }
  if (i === nameStart || !/[A-Za-z]/.test(text[nameStart])) {
    return null
  }
  if (i < text.length && !/[\s/>]/.test(text[i])) {
    return null
  }
  const name = text.slice(nameStart, i).toLowerCase()
  let quote = ''
  while (i < text.length) {
    const ch = text[i]
    if (quote) {
      if (ch === quote) {
        quote = ''
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '>') {
      return { end: i + 1, name, closing }
    } else if (ch === '<') {
      return null
    }
    i += 1
  }
  return null
}

/** Blanks HTML `<code>`, `<pre>` and `<!-- ... -->` spans in place, keeping every offset intact. */
export function blankHtmlCodeAndComments(text: string): string {
  if (!text.includes('<') || !text.includes('@')) {
    return text
  }
  const ranges: [number, number][] = []
  let openTag: 'code' | 'pre' | null = null
  let depth = 0
  let tagStart = 0
  for (let i = 0; i < text.length;) {
    const lt = text.indexOf('<', i)
    if (lt === -1) {
      break
    }
    if (isEscaped(text, lt)) {
      i = lt + 1
      continue
    }
    if (text.startsWith('<!--', lt)) {
      let end: number
      if (text.startsWith('<!-->', lt)) {
        end = lt + 5
      } else if (text.startsWith('<!--->', lt)) {
        end = lt + 6
      } else {
        const close = text.indexOf('-->', lt + 4)
        end = close === -1 ? text.length : close + 3
      }
      ranges.push([lt, end])
      i = end
      continue
    }
    const tag = scanHtmlTag(text, lt)
    if (!tag) {
      i = lt + 1
      continue
    }
    i = tag.end
    const selfClosing = !tag.closing && text[tag.end - 2] === '/'
    if (selfClosing || (tag.name !== 'code' && tag.name !== 'pre')) {
      continue
    }
    if (!tag.closing) {
      if (openTag === null) {
        openTag = tag.name
        tagStart = lt
        depth = 1
      } else if (openTag === tag.name) {
        depth += 1
      }
    } else if (openTag === tag.name) {
      depth -= 1
      if (depth === 0) {
        ranges.push([tagStart, tag.end])
        openTag = null
      }
    }
  }
  if (ranges.length === 0) {
    return text
  }
  ranges.sort((a, b) => a[0] - b[0])
  let result = ''
  let cursor = 0
  for (const [start, end] of ranges) {
    if (end <= cursor) {
      continue
    }
    const from = Math.max(start, cursor)
    result += text.slice(cursor, from) + blankPreservingNewlines(text.slice(from, end))
    cursor = end
  }
  return result + text.slice(cursor)
}
