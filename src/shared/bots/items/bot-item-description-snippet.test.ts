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

  it('drops list and heading marks inside blockquotes in the plain preview', () => {
    const description = [
      '> - first',
      '> 1. second',
      '> # heading',
      '> > - deep',
      '- > quote',
      '- >50% of requests fail'
    ].join('\n')
    expect(botItemDescriptionSnippet(description)).toBe(
      'first second heading deep quote >50% of requests fail'
    )
  })

  it('leaves out the marker of an alert and keeps a marker that is text', () => {
    const description = ['> [!WARNING]', '> Do not deploy', '', '> [!TIP] Try the flag'].join(
      '\r\n'
    )
    expect(botItemDescriptionSnippet(description)).toBe('Do not deploy [!TIP] Try the flag')
  })

  it('keeps the underscores of a dunder name while stripping `__` bold', () => {
    const description = [
      'Add __init__.py to the package and move snapshots out of __tests__/',
      'Guard the CLI with if __name__ == "__main__", this is __Not Optional__'
    ].join('\n')
    expect(botItemDescriptionSnippet(description)).toBe(
      'Add __init__.py to the package and move snapshots out of __tests__/ Guard the CLI with if __name__ == "__main__", this is Not Optional'
    )
  })

  it('leaves out the box of a task-list item and keeps a link named x', () => {
    const description = ['- [ ] Write tests', '1. [x] Ship', '- [x](https://orca.dev) link'].join(
      '\n'
    )
    expect(botItemDescriptionSnippet(description)).toBe('Write tests Ship x link')
  })
})
