// Repeating the Unicode class can exhaust the regex stack on a long paragraph.
const NON_PROSE = /[^\p{L}\p{M}\p{N} .,!?'"“”‘’()、。！？，…—–-]/u

export function plainMarkdownParagraphText(source: string): string | null {
  if (!/^\p{L}/u.test(source) || NON_PROSE.test(source) || /www\./i.test(source)) {
    return null
  }
  // Markdown includes trailing spaces in the paragraph position and excludes them from its text.
  return source.endsWith(' ') ? source.trimEnd() : source
}
