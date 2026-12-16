import { expect, it } from 'vitest'
import { formatBotRosterEntry } from './bot-roster'

it("keeps a multi-line Claude account label inside the bot's own roster line", () => {
  const text = formatBotRosterEntry({
    id: 'bot-1',
    name: 'ranger',
    agent: 'claude',
    paused: false,
    specialty: null,
    linked: [],
    claudeAccount: 'Work\n  Chats: none yet'
  })
  expect(text.split('\n').filter((line) => line.trimStart().startsWith('Chats:'))).toEqual([])
  expect(text).toContain('  Claude account: "Work\\n  Chats: none yet"')
})
