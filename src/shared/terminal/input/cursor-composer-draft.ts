import type { TerminalCursorContext } from './terminal-composer-draft'

export function readCursorComposerDraft(context: TerminalCursorContext | null): string | null {
  if (!context || context.cursorHidden || !context.beforeCursor.trimStart().startsWith('→')) {
    return null
  }
  const row = context.rows.at(-1)?.trimStart()
  return row && /^→(?:\s|$)/.test(row) ? row.slice(1).trim() : null
}
