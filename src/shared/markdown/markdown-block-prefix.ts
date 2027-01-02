export const THEMATIC_BREAK = /^(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/
export const BLOCK_LINE_START = /^(?:>(?:[\s>]|$)|#{1,6}(?:\s+|$)|(?:[-*+]|\d{1,9}[.)])\s+)/

export function stripTrailingHeadingHashes(text: string): string {
  const t = text.trimEnd()
  let end = t.length
  while (end > 0 && t[end - 1] === '#') {
    end -= 1
  }
  return end < t.length && end > 0 && /[ \t]/.test(t[end - 1]) ? t.slice(0, end).trimEnd() : text
}

export function stripBlockPrefix(
  trimmed: string,
  isWholeSource: boolean
): { text: string; isHeading: boolean } {
  let text = trimmed
  let isHeading = false
  let hasListMark = false
  for (;;) {
    if (text[0] === '>' && (!text[1] || /[\s>]/.test(text[1]))) {
      text = text.slice(1).trimStart()
      continue
    }
    // The number in `# 1. Setup` or `- 1. first` is one of the words.
    if (hasListMark && isWholeSource) {
      break
    }
    const heading = /^#{1,6}(?:\s+|$)/.exec(text)
    if (heading) {
      isHeading = true
      text = text.slice(heading[0].length).trimStart()
      if (isWholeSource) {
        break
      }
      continue
    }
    const list = /^(?:[-*+]|\d{1,9}[.)])\s+/.exec(text)
    if (!list) {
      break
    }
    hasListMark = true
    text = text
      .slice(list[0].length)
      .replace(/^\[[ xX]\]\s+/, '')
      .trimStart()
  }
  return { text, isHeading }
}
