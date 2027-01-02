// Text on the same line would break a Markdown block that opens the reply; a plain one-line reply is safe.
export const MARKDOWN_BLOCK_OPENING_PATTERN =
  /\n|^(?: {0,3}(?:#{1,6}[ \t]|>|(?:[-+*]|\d{1,9}[.)])[ \t]|(?:-[ \t]*){3,}$|(?:\*[ \t]*){3,}$|(?:_[ \t]*){3,}$)| {4}| {0,3}\t)/

/** Trim a plain comment. Keep indentation that opens a Markdown block, such as a 4-space code line. */
export function commentBodyKeepingBlockIndent(body: string): string {
  const withoutLeadingBlankLines = body.replace(/^(?:[ \t]*\r?\n)+/, '')
  const firstLine = withoutLeadingBlankLines.split(/\r?\n/, 1)[0]
  return MARKDOWN_BLOCK_OPENING_PATTERN.test(firstLine)
    ? withoutLeadingBlankLines.trimEnd()
    : body.trim()
}
