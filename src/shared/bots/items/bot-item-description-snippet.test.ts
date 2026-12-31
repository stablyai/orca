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

  it('keeps marks that are text inside a line while cleaning real headings, lists, tables and fences', () => {
    const description = [
      '# 1. Setup',
      'Todo:',
      '- ',
      'first',
      '1. ',
      'second',
      '',
      '| Plan | Price |',
      '|---|---|',
      '| Pro | $20 |',
      '',
      'match ## in a file',
      '',
      'type ``` to open a block'
    ].join('\n')
    expect(botItemDescriptionSnippet(description)).toBe(
      '1. Setup Todo: first second Plan Price Pro $20 match ## in a file type ``` to open a block'
    )
    // The scan stops inside this code block, before its closing fence.
    const long = ['Use ``` here', '```sh', 'pnpm build ## fast', 'pnpm test\n'.repeat(600), '```']
    expect(botItemDescriptionSnippet(long.join('\n'))).toMatch(
      /^Use ``` here pnpm build ## fast pnpm test pnpm test .*\u2026$/
    )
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

  it('never ends on the first glyph of a combined emoji when truncating', () => {
    const prefix = `${'a'.repeat(119)} ${'b'.repeat(117)}`
    const preview = botItemDescriptionSnippet(`${prefix}👨‍👩‍👧‍👦`)
    // The word-break decision is unchanged, so both words survive and the emoji is dropped whole.
    expect(preview).toBe(`${prefix}\u2026`)
    expect(preview.length).toBe(238)
  })
})
