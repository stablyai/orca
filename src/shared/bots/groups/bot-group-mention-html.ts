const blank = (span: string): string => ' '.repeat(span.length)
const blankPreservingNewlines = (span: string): string => span.replace(/[^\r\n]/g, ' ')

function isEscaped(text: string, index: number): boolean {
  let slashes = 0
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i -= 1) {
    slashes += 1
  }
  return slashes % 2 === 1
}

function scanCommentEnd(text: string, start: number): number {
  if (text.startsWith('<!-->', start)) {
    return start + 5
  }
  if (text.startsWith('<!--->', start)) {
    return start + 6
  }
  const close = text.indexOf('-->', start + 4)
  return close === -1 ? text.length : close + 3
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

/** Finds the end of the matching closing tag for `target`, skipping HTML comments along the way. */
function findClosingTagEnd(text: string, target: 'code' | 'pre', from: number): number {
  for (let i = from; i < text.length;) {
    const lt = text.indexOf('<', i)
    if (lt === -1) {
      return -1
    }
    if (isEscaped(text, lt)) {
      i = lt + 1
      continue
    }
    if (text.startsWith('<!--', lt)) {
      i = scanCommentEnd(text, lt)
      continue
    }
    const tag = scanHtmlTag(text, lt)
    if (!tag) {
      i = lt + 1
      continue
    }
    if (tag.closing && tag.name === target) {
      return tag.end
    }
    i = tag.end
  }
  return -1
}

/** Blanks `unaddressed` spans and HTML `<code>`/`<pre>`/`<!-- ... -->` in one left-to-right pass,
 *  so whichever construct opens first owns its closing delimiter and all offsets stay intact. */
export function blankUnaddressedWithHtml(text: string, unaddressed: RegExp): string {
  if (!text.includes('<') || !text.includes('@')) {
    return text.replace(unaddressed, blank)
  }
  const pattern = new RegExp(unaddressed.source, unaddressed.flags)
  const unclosed = new Set<'code' | 'pre'>()
  let result = ''
  let cursor = 0
  let htmlPos = 0
  let match = pattern.exec(text)
  while (cursor < text.length) {
    while (match && match.index < cursor) {
      pattern.lastIndex = cursor
      match = pattern.exec(text)
    }
    const matchStart = match ? match.index : text.length
    let htmlSpan: [number, number] | null = null
    let i = Math.max(cursor, htmlPos)
    while (i < matchStart) {
      const lt = text.indexOf('<', i)
      if (lt === -1 || lt >= matchStart) {
        i = matchStart
        break
      }
      if (isEscaped(text, lt)) {
        i = lt + 1
        continue
      }
      if (text.startsWith('<!--', lt)) {
        htmlSpan = [lt, scanCommentEnd(text, lt)]
        break
      }
      const tag = scanHtmlTag(text, lt)
      if (!tag) {
        i = lt + 1
        continue
      }
      i = tag.end
      const selfClosing = !tag.closing && text[tag.end - 2] === '/'
      if (selfClosing || tag.closing || (tag.name !== 'code' && tag.name !== 'pre')) {
        continue
      }
      if (unclosed.has(tag.name)) {
        continue
      }
      const closeEnd = findClosingTagEnd(text, tag.name, tag.end)
      if (closeEnd === -1) {
        unclosed.add(tag.name)
        continue
      }
      htmlSpan = [lt, closeEnd]
      break
    }
    if (htmlSpan) {
      const [start, end] = htmlSpan
      result += text.slice(cursor, start) + blankPreservingNewlines(text.slice(start, end))
      cursor = end
      htmlPos = end
    } else if (match) {
      const end = match.index + match[0].length
      result += text.slice(cursor, match.index) + blank(match[0])
      cursor = end
      htmlPos = end
      match = pattern.exec(text)
    } else {
      break
    }
  }
  return result + text.slice(cursor)
}
