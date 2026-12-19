import type { TokenizeCustomCommandResult } from './source-control/ai/generation/commit-message-prompt'

/** A `~` at `index` the shell would turn into a home folder: bare, `~/`, `~user`, `~+`, `~-` (and `~\` on Windows). */
function expandsHome(line: string, index: number, backslashEscapes: boolean): boolean {
  const next = line[index + 1]
  return next === undefined || /[\s/A-Za-z_+-]/.test(next) || (!backslashEscapes && next === '\\')
}

/** An unquoted home `~` opening a non-command token, or a leading `KEY=` value (also after an unquoted `:`). */
export function hasUnexpandedTilde(
  line: string,
  parsed: Extract<TokenizeCustomCommandResult, { ok: true }>,
  commandIndex: number,
  backslashEscapes: boolean
): boolean {
  return parsed.tokens.some((token, index) => {
    if (index === commandIndex) {
      return false
    }
    const { start, end } = parsed.spans[index]!
    if (line[start] === '~' && expandsHome(line, start, backslashEscapes)) {
      return true
    }
    const key =
      commandIndex < 0 || index < commandIndex
        ? /^(?:--env=)?[A-Za-z_][A-Za-z0-9_]*=/.exec(token)?.[0]
        : undefined
    if (key === undefined || !line.startsWith(key, start)) {
      return false
    }
    const valueStart = start + key.length
    let quote: string | null = null
    for (let at = valueStart; at < end; at++) {
      const char = line[at]!
      if (quote === "'") {
        quote = char === "'" ? null : quote
      } else if (backslashEscapes && char === '\\') {
        at += 1
      } else if (quote === '"') {
        quote = char === '"' ? null : quote
      } else if (char === "'" || char === '"') {
        quote = char
      } else if (
        char === '~' &&
        (at === valueStart || line[at - 1] === ':') &&
        expandsHome(line, at, backslashEscapes)
      ) {
        return true
      }
    }
    return false
  })
}
