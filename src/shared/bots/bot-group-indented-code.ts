import {
  columns,
  leadingSpace,
  openingFence
} from '../native-chat/input/composer/native-chat-markdown-lines'

export const INDENTED_CODE = /^(?: {4}| {0,3}\t)[ \t]*\S/m
export const STARTS_WITH_CODE = /^(?:[ \t]*[\r\n])*(?: {4}| {0,3}\t)/
const BLOCK_BOUNDARY = /^(?:#{1,6}(?:[ \t]|$)|>|([-*_])(?:[ \t]*\1){2,}[ \t]*$)/

// An indented block needs four columns beyond its list item and cannot interrupt a paragraph.
export function blankCodeBlocks(text: string): string {
  if (!text.includes('@') || !/(?: {4}|\t|```|~~~)/.test(text)) {
    return text
  }
  const items: { column: number; delimiter: string }[] = []
  let paragraph = false
  let fence: string | undefined
  return text.replace(/([^\r\n]*)(\r\n?|\n|$)/g, (whole, line: string, end: string) => {
    const space = leadingSpace(line)
    const body = line.slice(space.length)
    const indent = columns(space)
    const mask = () => ' '.repeat(line.length) + end
    const container = items.at(-1)?.column ?? 0
    if (fence && (indent >= container || !body)) {
      if (indent < container + 4 && body.startsWith(fence) && /^(?:`+|~+)[ \t]*$/.test(body)) {
        fence = undefined
      }
      return mask()
    }
    fence = undefined
    if (!body) {
      paragraph = false
      return whole
    }
    let depth = items.length
    while (depth && indent < items[depth - 1].column) {
      depth--
    }
    if (indent >= (items[depth - 1]?.column ?? 0) + 4) {
      return paragraph ? whole : mask()
    }
    let content = body
    let column = indent
    // A thematic break owns the whole line, even when it looks like nested bullets.
    while (content !== body || !BLOCK_BOUNDARY.test(body)) {
      const match = /^([-+*]|\d{1,9}[.)])([ \t]+|$)/.exec(content)
      if (!match) {
        break
      }
      const [, bullet, space] = match
      const delimiter = bullet.slice(-1)
      const sibling = items[depth]?.delimiter === delimiter
      const rest = content.slice(match[0].length)
      if (
        paragraph &&
        !sibling &&
        (!rest || (bullet.length > 1 && Number.parseInt(bullet, 10) !== 1))
      ) {
        break
      }
      column += bullet.length
      const padding = columns(space, column)
      column += padding > 4 || !rest ? 1 : padding
      items.length = depth
      items.push({ column, delimiter })
      depth++
      paragraph = false
      if (padding > 4) {
        return mask()
      }
      content = rest
    }
    const boundary =
      BLOCK_BOUNDARY.test(content) || (paragraph && /^(?:=+|-+)[ \t]*$/.test(content))
    const marker = openingFence(content)?.marker
    // A lazy continuation may omit list indentation without leaving the item.
    if (!paragraph || boundary || marker) {
      items.length = depth
    }
    fence = marker
    paragraph = Boolean(content) && !marker && !boundary
    return fence ? mask() : whole
  })
}
