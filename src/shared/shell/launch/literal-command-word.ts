import type { AgentStartupShell } from '../../agent-launch/startup/tui-agent-startup-shell'
import { POWERSHELL_TYPOGRAPHIC_SINGLE_QUOTES } from './powershell-native-argument'

/** Called on the source character before the tokenizer consumes any following escape or quote. */
export function canChangeShellWord(
  shell: AgentStartupShell,
  source: string,
  at: number,
  quote: '"' | "'" | null,
  atWordStart: boolean
): boolean {
  const ch = source[at]
  const next = source[at + 1]
  if (shell === 'cmd') {
    // Percent and delayed exclamation expansion can run even inside double quotes.
    return (
      ch === '%' ||
      ch === '!' ||
      (quote === null && ('()'.includes(ch) || (ch === '^' && (next === '!' || next === '%'))))
    )
  }
  if (quote !== "'" && ch === '$') {
    return next !== undefined && !/[\s/]/.test(next) && !(next === '"' && quote === '"')
  }
  if (shell === 'powershell') {
    // Smart quotes can terminate a string the ASCII tokenizer would still consider quoted.
    return (
      (POWERSHELL_TYPOGRAPHIC_SINGLE_QUOTES.includes(ch) &&
        (quote === null || (quote === "'" && next !== ch))) ||
      (/[\u201c-\u201e]/.test(ch) && quote !== "'") ||
      (quote === null && ('~*?[]'.includes(ch) || (atWordStart && '#@'.includes(ch))))
    )
  }
  return (
    (quote !== "'" && (ch === '`' || ch === '!')) ||
    (quote === null && '~*?[]{}'.includes(ch)) ||
    // Fish treats backslash before a quote or backslash specially even in single quotes.
    (quote === "'" && ch === '\\' && (next === "'" || next === '\\'))
  )
}
