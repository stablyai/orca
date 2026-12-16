/** Keep raw offsets and escapes. An unfinished string consumes the rest of the script without rescanning it. */
export function* nativeChatVisualScriptStrings(
  script: string
): Generator<{ value: string; start: number }> {
  let at = 0
  while (at < script.length) {
    const quote = script[at++]
    if (quote === '/' && (script[at] === '/' || script[at] === '*')) {
      const stop = script[at] === '/' ? '\n' : '*/'
      const end = script.indexOf(stop, at + 1)
      if (end === -1) {
        return
      }
      at = end + stop.length
      continue
    }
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
