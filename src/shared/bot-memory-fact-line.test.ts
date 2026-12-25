import { describe, expect, it } from 'vitest'
import { botMemoryFactLine } from './bot-memory-fact-line'
import { dropBotMemoryFact, parseBotMemoryFacts } from './bot-memory-lines'

describe('botMemoryFactLine', () => {
  it('names one fact among lines whose words differ only in the dates they open with', () => {
    const lines = [
      '- 2026-12-05 deploys at noon',
      '- 2026-12-22 2026-12-05 deploys at noon',
      '2026-12-22 2026-12-22 2026-12-05 deploys at noon',
      '* 2026-12-22: 2026-12-06 deploys at noon · from: Slack, Dana'
    ]
    const memory = lines.join('\r\n')
    for (const [index, fact] of parseBotMemoryFacts(memory).entries()) {
      expect(dropBotMemoryFact(memory, botMemoryFactLine(memory, fact))).toEqual({
        text: lines.filter((_line, other) => other !== index).join('\r\n'),
        dropped: 1
      })
    }
  })
})
