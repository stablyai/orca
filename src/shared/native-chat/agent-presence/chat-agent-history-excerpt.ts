/** One line of a chat as the history excerpt keeps it. */
export type ChatAgentHistoryTurn = { role: 'user' | 'assistant'; text: string }

const FIRST_TURN_CHARS = 4_000
const TURN_CHARS = 2_000
const RECENT_TURNS = 12
const EXCERPT_CHARS = 30_000

function clip(text: string, max: number): string {
  const trimmed = text.trim()
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max)} […]`
}

/** What Orca keeps of a chat for a restart whose session file is gone: the first request, then the latest turns. */
export function chatAgentHistoryExcerpt(turns: readonly ChatAgentHistoryTurn[]): string | null {
  const spoken = turns.filter((turn) => turn.text.trim().length > 0)
  if (spoken.length === 0) {
    return null
  }
  const recent = spoken.slice(-RECENT_TURNS)
  const first = spoken[0]
  const lines = [
    ...(recent.includes(first)
      ? []
      : [`[user, first request] ${clip(first.text, FIRST_TURN_CHARS)}`]),
    ...(spoken.length > recent.length + 1 ? ['[… earlier turns left out …]'] : []),
    ...recent.map((turn) => `[${turn.role}] ${clip(turn.text, TURN_CHARS)}`)
  ]
  const text = lines.join('\n\n')
  return text.length <= EXCERPT_CHARS ? text : `[…]\n${text.slice(-EXCERPT_CHARS)}`
}

/** The first message of a new session seeded from Orca's saved excerpt. Agent-facing, so not localized. */
export function chatAgentSavedHistoryRestartPrompt(excerpt: string): string {
  return [
    "This is a new session. The previous session in this chat ended and can't be resumed: its session file is gone.",
    'Orca saved the conversation below (its first request and latest turns). Read it, then continue where it left off.',
    '',
    '<previous-conversation>',
    // A turn quoting the closing tag must not end the block early.
    excerpt.replaceAll('</previous-conversation>', '<\\/previous-conversation>'),
    '</previous-conversation>'
  ].join('\n')
}
