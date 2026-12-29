// Repeating the Unicode class can exhaust the regex stack on a long paragraph.
const NON_PROSE = /[^\p{L}\p{M}\p{N} \n.,:;!?'"“”‘’()、。！？，：；…—–-]/u

export function plainMarkdownParagraphText(source: string, allowSoftBreaks = false): string | null {
  if (!/^\p{L}/u.test(source) || NON_PROSE.test(source) || /www\./i.test(source)) {
    return null
  }
  // A line can start a block. Even one space before a break changes the text.
  if (source.includes('\n') && (!allowSoftBreaks || / \n|\n(?!\p{L}|$)/u.test(source))) {
    return null
  }
  return source.trimEnd()
}
