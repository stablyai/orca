/** A `$NAME` a shell would fill in: outside single quotes, respecting escapes, in or out of double quotes. */
export function expandsVariable(line: string, backslashEscapes: boolean): boolean {
  let quote: "'" | '"' | null = null
  for (let index = 0; index < line.length; index++) {
    const char = line[index]
    if (quote === "'") {
      if (char === "'") {
        quote = null
      }
      continue
    }
    if (backslashEscapes && char === '\\' && index + 1 < line.length) {
      if (quote === null || '$`"\\'.includes(line[index + 1]!)) {
        index += 1
        continue
      }
    }
    if (quote === '"') {
      if (char === '"') {
        quote = null
      } else if (char === '$' && /[A-Za-z_]/.test(line[index + 1] ?? '')) {
        return true
      }
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
    } else if (char === '$' && /[A-Za-z_]/.test(line[index + 1] ?? '')) {
      return true
    }
  }
  // An unmatched apostrophe is punctuation, not a quote: the tail after it stays literal text.
  if (quote === "'") {
    const tail = line.lastIndexOf("'")
    for (let rest = tail + 1; rest < line.length; rest++) {
      if (backslashEscapes && line[rest] === '\\' && rest + 1 < line.length) {
        rest += 1
        continue
      }
      if (line[rest] === '$' && /[A-Za-z_]/.test(line[rest + 1] ?? '')) {
        return true
      }
    }
  }
  return false
}
