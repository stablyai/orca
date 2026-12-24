import {
  CLAUDE_AUTO_BLOCK_COUNTDOWN_RE,
  CLAUDE_DIALOG_FOOTER_RE
} from './approvals/claude-permission-dialog-text'
import type { ChatApproval } from './native-chat-interactive-prompt'

// Claude's unnumbered No/Yes menu never matches: no key answers it by label, so it gets no card.
const OPTION = /^ {0,3}(?:[❯›>] )?(\d)\. (.+)$/
const OPTION_CONTINUATION = /^ {5,}\S/
// Drawn from column 0, while everything inside a dialog is indented: no command line can pass for one.
const BOX_RULE = /^╌{8,}$/
const BORDER = /^ │(?: |$)/
const BORDER_OR_INDENT = /^ (?:│(?: |$))?/
const COUNTDOWN_PARAGRAPH = new RegExp(
  `^[^│\\w]*Claude Code will ${CLAUDE_AUTO_BLOCK_COUNTDOWN_RE.source}`
)

/** A numbered choice Claude's terminal shows when it waits without saying why (its auto-mode
 *  confirmation has no permission hook): the question, the whole command, and one option per number.
 *  Null unless all of it is on screen, so nobody approves a command they cannot read. */
export function parseTerminalChoicePrompt(screen: string): ChatApproval | null {
  const lines = screen.split('\n').map((line) => line.trimEnd())
  // Only a menu under nothing but Claude's footer: a list printed by a tool must never be answerable.
  const footer = lines.findLastIndex((line) => line)
  if (!CLAUDE_DIALOG_FOOTER_RE.test(lines[footer] ?? '')) {
    return null
  }
  const menuEnd = lines.findLastIndex((line, index) => line && index < footer)
  const menuStart = lines.findLastIndex(
    (line, index) => index <= menuEnd && OPTION.exec(line)?.[1] === '1'
  )
  const labels = menuStart === -1 ? null : optionLabels(lines.slice(menuStart, menuEnd + 1))
  const question = lines.findLastIndex((line, index) => line && index < menuStart)
  const title = lines[question]?.trim()
  if (!labels || !title?.endsWith('?')) {
    return null
  }
  const boxEnd = lines.findLastIndex((line, index) => index < question && BOX_RULE.test(line))
  const boxStart = lines.findLastIndex((line, index) => index < boxEnd && BOX_RULE.test(line))
  const command = lines.slice(boxStart + 1, boxEnd)
  const reason = lines.slice(boxEnd + 1, question)
  if (
    boxStart === -1 ||
    !isWholeCommand(command) ||
    // A line from column 0 is outside this dialog, so the box above it belongs to another one.
    [...command, ...reason].some((line) => line && !line.startsWith(' '))
  ) {
    return null
  }
  const commandText = unboxed(command)
  const reasonText = unboxed(withoutCountdown(reason)).trim()
  return {
    title,
    detail: `${commandText}\n\n${reasonText}`.trimEnd(),
    options: labels.map((label, index) => ({ label, send: String(index + 1) })),
    screenMenu: JSON.stringify([title, commandText, reasonText, ...labels])
  }
}

/** Claude borders every row of a command that fills more than one, and leaves a single row bare. */
function isWholeCommand(rows: readonly string[]): boolean {
  return rows.length === 1
    ? rows[0] !== ''
    : rows.length > 1 && rows.every((row) => BORDER.test(row))
}

function unboxed(rows: readonly string[]): string {
  return rows.map((row) => row.replace(BORDER_OR_INDENT, '')).join('\n')
}

/** The labels of options numbered 1, 2, 3… in order, wrapped rows joined; null for anything else. */
function optionLabels(rows: readonly string[]): string[] | null {
  const labels: string[] = []
  for (const row of rows) {
    const [, number, label] = OPTION.exec(row) ?? []
    if (label && number === String(labels.length + 1)) {
      labels.push(label)
    } else if (labels.length > 0 && OPTION_CONTINUATION.test(row)) {
      labels.push(`${labels.pop()} ${row.trim()}`)
    } else {
      return null
    }
  }
  return labels.length > 1 ? labels : null
}

/** The countdown paragraph changes every second, so it cannot be part of a menu's identity. */
function withoutCountdown(rows: readonly string[]): readonly string[] {
  for (const start of rows.keys()) {
    const blank = rows.indexOf('', start)
    const end = blank === -1 ? rows.length : blank
    const paragraph = rows.slice(start, end).map((row) => row.trim())
    if (COUNTDOWN_PARAGRAPH.test(paragraph.join(' '))) {
      return [...rows.slice(0, start), ...rows.slice(end)]
    }
  }
  return rows
}
