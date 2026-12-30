const EXPANSION_OR_QUOTE_RE = /\$\{[^{}]*\}|`[^`]*`|'[^']*'|"[^"]*"/g
// Two values without an operator between them, or a line that starts with a path such as `/bin/rm`.
const NOT_ARITHMETIC_RE = /[\w$.)}\]]\s+[\w$.({[]|\n(?:\/[\w.-]+|~)\//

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
  let text = script.slice(start + 2, end - 1)
  for (let before = ''; before !== text;) {
    before = text
    text = text.replace(EXPANSION_OR_QUOTE_RE, '$$')
  }
  return NOT_ARITHMETIC_RE.test(maskSubstitutions(text))
}

/** `$` for each `$(...)`, whose own words say nothing about the text around it. */
function maskSubstitutions(text: string): string {
  let masked = ''
  let depth = 0
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (depth > 0) {
      depth += char === '(' ? 1 : char === ')' ? -1 : 0
    } else {
      masked += char
      if (char === '$' && text[index + 1] === '(') {
        depth = 1
        index += 1
      }
    }
  }
  return masked
}
