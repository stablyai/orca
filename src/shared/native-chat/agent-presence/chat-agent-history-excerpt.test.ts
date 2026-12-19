import { describe, expect, it } from 'vitest'
import { chatAgentHistoryExcerpt } from './chat-agent-history-excerpt'

describe('chatAgentHistoryExcerpt', () => {
  it('keeps the first request and the latest turns, in order, and marks what it left out', () => {
    const turns = Array.from({ length: 30 }, (_, index) => ({
      role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
      text: `turn ${index}`
    }))
    const lines = chatAgentHistoryExcerpt(turns)?.split('\n\n')
    expect(lines).toEqual([
      '[user, first request] turn 0',
      '[… earlier turns left out …]',
      ...turns.slice(-12).map((turn) => `[${turn.role}] ${turn.text}`)
    ])
  })
})
