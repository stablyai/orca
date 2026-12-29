import { describe, expect, it } from 'vitest'
import { automationResultReadCaption } from './bot-automation-result-note'

describe('automationResultReadCaption', () => {
  it('keeps dollar replacement patterns literal in bot names across all states', () => {
    const botName = "Cash $$ and $& and $` and $'"

    expect(automationResultReadCaption({ botName })).toBe(
      `${botName} hasn't read this yet. It goes with your next message.`
    )
    expect(automationResultReadCaption({ botName, readWith: 'msg-1' })).toBe(
      `${botName} read this with your next message.`
    )
    expect(automationResultReadCaption({ botName }, true)).toBe(
      `Arrived before the chat was cleared. It won't go to ${botName}.`
    )
  })
})
