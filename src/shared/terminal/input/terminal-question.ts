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
const NOT_WORDS_RE = new RegExp(String.raw`[\s\u2500-\u259F]+`, 'g')
/** Leads a question whose top has scrolled off. */
const CUT = '...'

/** What a phone says it read of a terminal that is not on its screen. No question's digest reads like this. */
export const TERMINAL_HIDDEN = 'hidden'

/** The same words however a terminal of some width breaks them. */
export const squashTerminalWords = (text: string): string => text.replace(NOT_WORDS_RE, '')

/**
 * What Claude or Codex asks on this screen, down to its answers: the next key picks one. Null while Claude's
 * message box is up, which then takes the keys though a question waits over it; undefined when neither shows.
 */
export function readTerminalQuestion(screen: readonly string[]): string | null | undefined {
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
  const words = squashTerminalWords(
    above.slice(Math.max(top, 0)).join('\n').replace(COUNTDOWN_RE, '')
  )
  return words === '' ? undefined : `${top === -1 ? CUT : ''}${words}`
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
