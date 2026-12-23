import {
  columns,
  leadingSpace,
  openingFence,
  parseListItem,
  type ListItem
} from '../native-chat/input/composer/native-chat-markdown-lines'

export const INDENTED_CODE = /^(?: {4}| {0,3}\t)[ \t]*\S/m
export const STARTS_WITH_CODE = /^(?:[ \t]*[\r\n])*(?: {4}| {0,3}\t)/
const BLOCK_BOUNDARY = /^(?:#{1,6}(?:[ \t]|$)|>|([-*_])(?:[ \t]*\1){2,}[ \t]*$)/

// An indented block needs four columns beyond its list item and cannot interrupt a paragraph.
export function blankCodeBlocks(text: string): string {
  if (!text.includes('@') || !/(?: {4}|\t|```|~~~)/.test(text)) {
    return text
  }
  const items: ListItem[] = []
  let paragraph = false
  let fence: string | undefined
  return text.replace(/([^\r\n]*)(\r\n?|\n|$)/g, (whole, line: string, end: string) => {
    const space = leadingSpace(line)
    const body = line.slice(space.length)
    const indent = columns(space)
    const mask = () => ' '.repeat(line.length) + end
    const container = items.at(-1)?.contentColumn ?? 0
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
    while (depth && indent < items[depth - 1].contentColumn) {
      depth--
    }
    if (indent >= (items[depth - 1]?.contentColumn ?? 0) + 4) {
      return paragraph ? whole : mask()
    }
    const listed = parseListItem(line)
    const sibling =
      listed?.ordered &&
      items.some(
        (item) => item.width === indent && item.ordered?.delimiter === listed.ordered?.delimiter
      )
    const item =
      paragraph && !sibling && listed?.ordered && listed.ordered.number !== 1 ? null : listed
    const content = item ? line.slice(item.contentStart) : body
    const boundary =
      BLOCK_BOUNDARY.test(content) || (paragraph && !item && /^(?:=+|-+)[ \t]*$/.test(body))
    const marker = openingFence(content)?.marker
    // A lazy continuation can omit the list indentation without leaving the item.
    if (paragraph && !item && !boundary && !marker) {
      return whole
    }
    items.length = depth
    if (item) {
      items.push(item)
      // More than four columns of padding put code on the marker line itself.
      const width = item.ordered ? item.ordered.digits + 1 : 1
      if (columns(leadingSpace(body.slice(width)), indent + width) > 4) {
        paragraph = false
        return mask()
      }
    }
    fence = marker
    paragraph = !marker && !boundary
    return fence ? mask() : whole
  })
}
