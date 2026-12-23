import {
  columns,
  leadingSpace,
  parseListItem
} from '../native-chat/input/composer/native-chat-markdown-lines'

export const INDENTED_CODE = /^(?: {4}| {0,3}\t)[ \t]*\S/m

// A code block needs four columns beyond its list item and cannot interrupt a paragraph.
export function blankIndentedCode(text: string): string {
  if (!text.includes('@') || !INDENTED_CODE.test(text)) {
    return text
  }
  const items: number[] = []
  let paragraph = false
  return text.replace(/([^\r\n]*)(\r\n?|\n|$)/g, (whole, line: string, end: string) => {
    if (!line.trim()) {
      paragraph = false
      return whole
    }
    const indent = columns(leadingSpace(line))
    while (indent < (items.at(-1) ?? 0)) {
      items.pop()
    }
    if (!paragraph && indent >= (items.at(-1) ?? 0) + 4) {
      return ' '.repeat(line.length) + end
    }
    const item = parseListItem(line)
    if (item) {
      items.push(item.contentColumn)
    }
    paragraph = true
    return whole
  })
}
