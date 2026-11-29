import { describe, expect, it } from 'vitest'
import { BOT_CREATED_KICKOFF, BOT_CREATED_STATUS_LABEL } from '../bot-created-kickoff'
import { botChatRowPreview } from './bot-chat-preview-text'

describe('botChatRowPreview', () => {
  it('shows the last reply over the last ask', () => {
    expect(
      botChatRowPreview({ home: false, lastAsked: 'Fix the build', lastSaid: '**Done**' })
    ).toBe('Done')
  })

  it('falls back to the last ask when there is no reply', () => {
    expect(botChatRowPreview({ home: false, lastAsked: 'Fix the build', lastSaid: null })).toBe(
      'Fix the build'
    )
  })

  it('keeps the setup label on the live Home', () => {
    expect(
      botChatRowPreview({ home: true, lastAsked: BOT_CREATED_STATUS_LABEL, lastSaid: null })
    ).toBe(BOT_CREATED_STATUS_LABEL)
  })

  it('drops the setup label from a Home a reset replaced', () => {
    expect(
      botChatRowPreview({ home: false, lastAsked: BOT_CREATED_STATUS_LABEL, lastSaid: null })
    ).toBe('')
    expect(
      botChatRowPreview({ home: false, lastAsked: `${BOT_CREATED_KICKOFF} extra`, lastSaid: null })
    ).toBe('')
  })

  it("still shows a replaced Home's reply", () => {
    expect(
      botChatRowPreview({ home: false, lastAsked: BOT_CREATED_STATUS_LABEL, lastSaid: 'Hi there' })
    ).toBe('Hi there')
  })
})
