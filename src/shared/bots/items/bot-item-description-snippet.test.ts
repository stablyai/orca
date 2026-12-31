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

  it('keeps the underscores of a dunder name while stripping `__` bold', () => {
    const description = [
      'Add __init__.py to the package and move snapshots out of __tests__/',
      'Guard the CLI with if __name__ == "__main__", this is __Not Optional__'
    ].join('\n')
    expect(botItemDescriptionSnippet(description)).toBe(
      'Add __init__.py to the package and move snapshots out of __tests__/ Guard the CLI with if __name__ == "__main__", this is Not Optional'
    )
  })

  it('replaces visual directives outside fences with literal title or filename', () => {
    const description = [
      '::orca-visual{file="latency.html" title="1. Weekly Latency"}',
      '::orca-visual{file="breakdown.html"}',
      '```md',
      '::orca-visual{file="inside.html" title="Keep Raw"}',
      '```'
    ].join('\n')
    expect(botItemDescriptionSnippet(description)).toBe(
      '1. Weekly Latency breakdown.html ::orca-visual{file="inside.html" title="Keep Raw"}'
    )
  })
})
