/** A fence longer than any backtick run in the text, so the text can't close it. */
export function fencedCode(text: string, language = ''): string {
  let longest = 0
  for (const run of text.matchAll(/`+/g)) {
    longest = Math.max(longest, run[0].length)
  }
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}${language}\n${text.replace(/\n$/, '')}\n${fence}`
}

/** Fences selected code, dropping blank edge lines but not the first line's indentation. */
export function fencedSelection(code: string): string {
  const text = code.replace(/^(?:[^\S\n]*\n)+/, '').trimEnd()
  return text && fencedCode(text)
}
