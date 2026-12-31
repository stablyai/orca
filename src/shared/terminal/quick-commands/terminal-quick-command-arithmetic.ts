// Two values without an operator between them, or a line that starts with a path such as `/bin/rm`; `/5/` divides.
const NOT_ARITHMETIC_RE = /[\w$.)}\]]\s+[\w$.({[]|\n(?:\/(?!\d+\/)[\w.-]+|~)\//

/** Adds each `((` that a touching `))` closes and that can be arithmetic to `starts`. Offsets are in the whole script. */
export function trackArithmetic(lines: string[], starts: Set<number>) {
  const script = lines.join('\n')
  const opened: number[] = []
  const closed = new Map<number, number>()
  return {
    /** Whether an earlier pass found that arithmetic starts here. */
    open(depth: number, at: number, before?: string): boolean {
      // The `(` of `<(` or `>(` holds commands, so `<((a; b))` is a subshell in one.
      opened[depth] = before === '<' || before === '>' ? -2 : at
      return starts.has(at)
    },
    /** A `case` is a command, so the parentheses right around it are not arithmetic. */
    holdsCommands(depth: number): void {
      opened[depth] = -2
    },
    close(depth: number, at: number): void {
      const start = opened[depth]
      if (closed.get(start + 1) === at - 1 && !holdsSubshells(script, start, at)) {
        starts.add(start)
      }
      closed.set(start, at)
    }
  }
}

/** dash reads `((a b` as two nested subshells, where a missing `;` would make its commands one. */
function holdsSubshells(script: string, start: number, end: number): boolean {
  if (script[start - 1] === '$') {
    return false
  }
  return NOT_ARITHMETIC_RE.test(maskQuotesAndExpansions(script.slice(start + 2, end - 1)))
}

/** `$` for each quoted text, `$(...)`, `${...}` and backquoted command, whose own words say nothing about the text around it. */
function maskQuotesAndExpansions(text: string): string {
  const closers: string[] = []
  let masked = ''
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    const closer = closers.at(-1)
    const expansion = char === '$' ? { '(': ')', '{': '}' }[text[index + 1]] : undefined
    const quoteEnd = char === "'" && closer !== '"' ? text.indexOf("'", index + 1) : -1
    if (char === closer) {
      closers.pop()
      masked += closers.length === 0 ? '$' : ''
    } else if (expansion) {
      closers.push(expansion)
      index += 1
    } else if (char === '"' || char === '`') {
      closers.push(char)
    } else if (char === '(' && closer === ')') {
      closers.push(')')
    } else if (quoteEnd > 0) {
      masked += closers.length === 0 ? '$' : ''
      index = quoteEnd
    } else {
      masked += closers.length === 0 ? char : ''
      index += char === '\\' && closers.length > 0 ? 1 : 0
    }
  }
  return closers.length === 0 ? masked : text
}
