import { BRACKETED_PASTE_START } from './terminal-bracketed-paste-text'
import { isTerminalPointerReportOnly } from './terminal-untyped-input'

// Why String.raw: the orcad bundle must stay ASCII, and the formatter unescapes regex literals.
const OPTION_RE = new RegExp(String.raw`^\s*(?:([\u276F\u203A])\s*)?(\d{1,2})\. \S`)
const RULE_RE = new RegExp(String.raw`^\s*[\u2500\u2594]{8,}`)
// Option 1 stands under its question, so a list right under the rule is one being written in the box.
const CLAUDE_BOX_RE = new RegExp(String.raw`^(?:\u276F(?!\s*(?:[2-9]|\d\d)\. )|!\u00A0)`)
const CODEX_CURSOR = '\u203A'
const CODEX_BOX_RE = new RegExp(String.raw`^\s*\u203A(?!\s*\d)`)
const CODEX_TITLE_RE = /^\s*(?:Would you like to|Do you want to approve) /
// Wrapped words of the last answer and the keys that work here.
const MAX_ROWS_UNDER_ANSWERS = 10
const COUNTDOWN_RE = /block this request in \d+:\d\d/
const POINTER_PRESS_RE = /\[(?:<[0-2];\d+;\d+M|M[ !"])/
const CURSOR_KEYS_RE = new RegExp(String.raw`^(?:[ \b\x7F]|\x1B[\[O][\d;]*[A-DFH])+$`)

/** What a phone says it read of a terminal that is not on its screen. No question's digest reads like this. */
export const TERMINAL_HIDDEN = 'hidden'

/** Keys and clicks can. What only moves about or edits a field's words can't, and often shows nothing. */
export function canAnswerTerminalQuestion(bytes: string): boolean {
  return isTerminalPointerReportOnly(bytes)
    ? POINTER_PRESS_RE.test(bytes)
    : !CURSOR_KEYS_RE.test(bytes) && !bytes.startsWith(BRACKETED_PASTE_START)
}

/**
 * What Claude or Codex asks on this screen, row by row down to its answers: the next key picks one. The answers
 * are left out, as one can be a field whose words change with every key. Null while Claude's message box is up,
 * which then takes the keys though a question waits over it; undefined when neither shows.
 */
export function readTerminalQuestion(screen: readonly string[]): string | null | undefined {
  const dialog = readDialog(screen)
  return dialog && dialog.question
}

/** The same down to its last row, so with all a key can change: the cursor, a check mark, a field's words. */
export function readTerminalQuestionAndAnswers(screen: readonly string[]): string | undefined {
  const dialog = readDialog(screen)
  return dialog ? `${dialog.question}\n${dialog.answers}` : undefined
}

function readDialog(
  screen: readonly string[]
): { question: string; answers: string } | null | undefined {
  const rows = screen.filter((row) => row.trim() !== '')
  const box = rows.findLastIndex(
    (row, at) => at > 0 && CLAUDE_BOX_RE.test(row) && isRule(rows[at - 1])
  )
  const answers = readAnswers(rows)
  if (!answers || box >= answers.first) {
    return box === -1 ? undefined : null
  }
  const above = rows.slice(0, answers.first)
  const codex = answers.cursor === CODEX_CURSOR
  const top = codex
    ? above.findLastIndex((row) => CODEX_TITLE_RE.test(row))
    : above.findLastIndex(isRule)
  if (codex && top === -1) {
    return undefined
  }
  const asked = above.slice(Math.max(top, 0)).map((row) => row.trim())
  const question = asked.join('\n').replace(COUNTDOWN_RE, '')
  return question ? { question, answers: rows.slice(answers.first).join('\n') } : undefined
}

const isRule = (row: string): boolean => RULE_RE.test(row)

/** The numbered answers that end the screen, one of them under the cursor. */
function readAnswers(rows: readonly string[]): { first: number; cursor: string } | null {
  const last = rows.findLastIndex((row) => OPTION_RE.test(row))
  const under = rows.slice(last + 1)
  if (
    last === -1 ||
    under.length > MAX_ROWS_UNDER_ANSWERS ||
    under.some((row) => isRule(row) || CODEX_BOX_RE.test(row))
  ) {
    return null
  }
  let cursor = ''
  let number = Number(OPTION_RE.exec(rows[last])?.[2])
  for (let at = last; at >= 0 && number > 0; at -= 1) {
    const option = OPTION_RE.exec(rows[at])
    if (option && Number(option[2]) === number) {
      cursor ||= option[1] ?? ''
      number -= 1
      if (number === 0 && at < last && cursor) {
        return { first: at, cursor }
      }
    }
  }
  return null
}
