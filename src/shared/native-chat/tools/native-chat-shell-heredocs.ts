import { posixShellWords } from './native-chat-tool-preview-prefix'

// Outside double quotes: single-quoted text, a comment or an escape, which are skipped; a double
// quote or parenthesis; a heredoc operator and its delimiter word (`<<EOF`, `<<'PR-BODY'`,
// `<<"EOF"`, `<<\EOF`, `<<-EOF`, never a `<<<` here-string or an arithmetic `1 << $n`); or a line end.
const CODE_TOKEN =
  /'[^']*'|(?<=^|[\s;&|(])#[^\n]*|\\[\s\S]|["()]|(?<!<)<<(-?)[ \t]*((?=[\w'"\\])(?:'[^'\n]*'|"(?:\\.|[^"\\\n])*"|\\.|[^\s;&|<>()`'"\\])+)|\n/gmu
// Inside double quotes: an escape, the closing quote, or a command substitution (not `$((`
// arithmetic), whose commands can open heredocs, as in `--body "$(cat <<'EOF'`.
const DOUBLE_QUOTED_TOKEN = /\\[\s\S]|"|\$\((?!\()/gu

/** Where the body that starts at `start` ends: after its delimiter line, or at the script's end. */
function heredocBodyEnd(script: string, start: number, delimiter: string, tabs: boolean): number {
  let lineStart = start
  while (lineStart < script.length) {
    const newline = script.indexOf('\n', lineStart)
    const lineEnd = newline === -1 ? script.length : newline
    const line = script.slice(lineStart, lineEnd).replace(/\r$/u, '')
    if ((tabs ? line.replace(/^\t+/u, '') : line) === delimiter) {
      return newline === -1 ? script.length : newline + 1
    }
    lineStart = lineEnd + 1
  }
  // Unterminated: everything after the declaration is the body, never commands.
  return script.length
}

/**
 * A script without its heredoc bodies and delimiter lines. Each declaration line keeps its own
 * commands, separators and spelling (`cat <<'EOF' > notes.md; git push 2>&1`), and the newline that
 * ends it, so the line after the delimiter still starts a new command.
 */
export function withoutHeredocBodyLines(script: string): string {
  const codeToken = new RegExp(CODE_TOKEN)
  const quotedToken = new RegExp(DOUBLE_QUOTED_TOKEN)
  let quoted = false
  // Open parentheses in the innermost code, and in each code around a `"$(` entered from it.
  let parens = 0
  const outerParens: number[] = []
  const pending: { delimiter: string; tabs: boolean }[] = []
  let kept = ''
  let from = 0
  let at = 0
  const nextToken = (): RegExpExecArray | null => {
    const scan = quoted ? quotedToken : codeToken
    scan.lastIndex = at
    return scan.exec(script)
  }
  for (let match = nextToken(); match; match = nextToken()) {
    const token = match[0]
    at = match.index + token.length
    if (quoted) {
      if (token === '$(') {
        outerParens.push(parens)
        parens = 0
      }
      // Only an escape stays in the quoted text; the closing quote and `$(` leave it.
      quoted = token.startsWith('\\')
      continue
    }
    if (match[2] !== undefined) {
      pending.push({
        delimiter: posixShellWords(match[2])?.[0] ?? match[2],
        tabs: match[1] === '-'
      })
    } else if (token === '"') {
      quoted = true
    } else if (token === '(') {
      parens++
    } else if (token === ')' && parens > 0) {
      parens--
    } else if (token === ')' && outerParens.length > 0) {
      // The `)` closing a `"$(` returns to its double-quoted text.
      parens = outerParens.pop() ?? 0
      quoted = true
    } else if (token === '\n' && pending.length > 0) {
      // Bodies follow the declaration line in the order their operators appeared.
      let end = at
      for (const { delimiter, tabs } of pending.splice(0)) {
        end = heredocBodyEnd(script, end, delimiter, tabs)
      }
      kept += script.slice(from, at)
      from = end
      at = end
    }
  }
  return kept + script.slice(from)
}
