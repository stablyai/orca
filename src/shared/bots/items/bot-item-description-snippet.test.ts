import { describe, expect, it } from 'vitest'
import { botItemDescriptionSnippet } from './bot-item-description-snippet'

describe('botItemDescriptionSnippet', () => {
  it('keeps a triple-backtick code span line while skipping fence delimiters', () => {
    const description = [
      '```orca serve``` crashes on startup',
      '```ts',
      'run()',
      '```',
      '  ~~~ sh `x`',
      'ls',
      '~~~'
    ].join('\r\n')
    expect(botItemDescriptionSnippet(description)).toBe('orca serve crashes on startup run() ls')
  })
})
