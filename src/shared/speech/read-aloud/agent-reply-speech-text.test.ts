import { describe, expect, it } from 'vitest'
import { agentReplySpeechText, readAloudChunks } from './agent-reply-speech-text'

describe('agentReplySpeechText', () => {
  it('reads prose, names code blocks once and drops markup and URLs', () => {
    const markdown = [
      '## Done',
      'Fixed **the race** in `session_store.ts`, see [the PR](https://example.com/pr/1).',
      '- kept snake_case_names',
      '````ts',
      'const secret = "```"',
      '````',
      'Details at https://example.com/x'
    ].join('\n')
    expect(agentReplySpeechText(markdown, 'Code block.')).toBe(
      'Done. Fixed the race in session_store.ts, see the PR. kept snake_case_names. Code block. Details at.'
    )
  })

  it('never reads code nested in lists or quotes, and keeps prose after inline code', () => {
    const markdown = [
      '1. Build:',
      '    - ```sh',
      '      rm -rf out',
      '      ```',
      '> ~~~',
      '> quoted code',
      '> ~~~',
      '```pnpm dev``` starts it',
      'Then open the app'
    ].join('\n')
    expect(agentReplySpeechText(markdown, 'Code block.')).toBe(
      'Build: Code block. pnpm dev starts it. Then open the app.'
    )
  })
})

describe('readAloudChunks', () => {
  it('keeps every word and never exceeds the chunk size', () => {
    const text = `${'word '.repeat(80)}End. ${'x'.repeat(30)}.`
    const chunks = readAloudChunks(text, 40)
    expect(chunks.every((chunk) => chunk.length <= 40)).toBe(true)
    expect(chunks.join(' ').split(/\s+/)).toEqual(text.trim().split(/\s+/))
  })

  it('breaks Chinese and Japanese between sentences, which have no spaces', () => {
    expect(readAloudChunks('构建完成了。测试通过了。', 8)).toEqual(['构建完成了。', '测试通过了。'])
  })
})
