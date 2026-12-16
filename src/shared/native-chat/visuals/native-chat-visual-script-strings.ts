import { skipScriptSlash } from '../../text/script-comment-stripping'

/** Keep raw offsets and escapes. An unfinished string consumes the rest of the script without rescanning it. */
export function* nativeChatVisualScriptStrings(
  script: string
): Generator<{ value: string; start: number }> {
  let previous = ''
  let at = 0
  while (at < script.length) {
    const quote = script.charAt(at++)
    if (quote === '/' && (script[at] === '/' || script[at] === '*')) {
      const stop = script[at] === '/' ? '\n' : '*/'
      const end = script.indexOf(stop, at + 1)
      if (end === -1) {
        return
      }
      at = end + stop.length
      continue
    }
    if (quote === '/') {
      at = skipScriptSlash(script, at - 1, previous)
      previous = '/'
      continue
    }
    if (/\s/.test(quote)) {
      continue
    }
    // A postfix update keeps the preceding operand, so a following slash is division.
    if ((quote === '+' || quote === '-') && script[at] === quote) {
      at += 1
      continue
    }
    previous = quote
    if (quote !== '"' && quote !== "'" && quote !== '`') {
      continue
    }
    const start = at
    while (at < script.length) {
      const char = script[at++]
      if (char === quote) {
        yield { value: script.slice(start, at - 1), start }
        break
      }
      if (char === '\\') {
        at += 1
      }
    }
  }
}
