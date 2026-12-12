import { describe, expect, it } from 'vitest'
import { botChatPreviewText } from './bot-chat-preview-text'

describe('botChatPreviewText', () => {
  it('drops single * and _ emphasis marks like ** and __', () => {
    expect(botChatPreviewText('All *unit* tests pass, see _notes_ and **details**.')).toBe(
      'All unit tests pass, see notes and details.'
    )
  })

  it('drops emphasis whose text contains the other delimiter', () => {
    expect(botChatPreviewText('Check *update_config and reload* next')).toBe(
      'Check update_config and reload next'
    )
    expect(botChatPreviewText('Result: _2 * 3 = 6_')).toBe('Result: 2 * 3 = 6')
    expect(botChatPreviewText('Use _*both*_ marks')).toBe('Use both marks')
  })

  it('keeps asterisks and underscores that do not mark emphasis', () => {
    expect(botChatPreviewText('2 * 3 * 4 in snake_case_name')).toBe('2 * 3 * 4 in snake_case_name')
    expect(botChatPreviewText('Run `*.ts` and `_private_` now')).toBe('Run *.ts and _private_ now')
    expect(botChatPreviewText('Keep *mixed_ delimiters and *trailing * intact')).toBe(
      'Keep *mixed_ delimiters and *trailing * intact'
    )
    expect(botChatPreviewText('Match src/*/foo_*.ts and C:\\repo\\*.ts')).toBe(
      'Match src/*/foo_*.ts and C:\\repo\\*.ts'
    )
  })
})
