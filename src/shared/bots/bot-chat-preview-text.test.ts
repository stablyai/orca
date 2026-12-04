import { describe, expect, it } from 'vitest'
import { botChatPreviewText } from './bot-chat-preview-text'

describe('botChatPreviewText', () => {
  it('drops single * and _ emphasis marks like ** and __', () => {
    expect(botChatPreviewText('All *unit* tests pass, see _notes_ and **details**.')).toBe(
      'All unit tests pass, see notes and details.'
    )
  })

  it('keeps asterisks and underscores that do not mark emphasis', () => {
    expect(botChatPreviewText('2 * 3 * 4 in snake_case_name')).toBe('2 * 3 * 4 in snake_case_name')
    expect(botChatPreviewText('Run `*.ts` and `_private_` now')).toBe('Run *.ts and _private_ now')
  })
})
