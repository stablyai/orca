// A slash, a scheme or a file extension makes a word a path, URL or filename.
const PATH_LIKE = /[\\/]|:\/\/|\.[A-Za-z0-9]{1,24}$/
// Whitespace, brackets and quotes end a word; a path is never longer than this.
const WORD_END = /[\s()[\]{}<>"'`]/
const MAX_WORD = 256

/** A delimiter inside a path or filename is text: `__init__.py`, `src/*.ts`. One at either end of
 *  the word still delimits, so `_src/app.ts_` and `(_src/app.ts_)` are emphasis. */
export function literalDelimiter(text: string, from: number, to: number): boolean {
  let start = from
  while (start > 0 && from - start < MAX_WORD && !WORD_END.test(text[start - 1])) {
    start--
  }
  let end = to
  while (end < text.length && end - to < MAX_WORD && !WORD_END.test(text[end])) {
    end++
  }
  const word = text.slice(start, end).replace(/[.,;:!?]+$/, '')
  if (from === start || to >= start + word.length) {
    return false
  }
  return PATH_LIKE.test(word.replace(/^[*_~]+|[*_~]+$/g, ''))
}
