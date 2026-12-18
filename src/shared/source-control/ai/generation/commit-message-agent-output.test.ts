import { describe, expect, it } from 'vitest'
import {
  cleanGeneratedCommitMessage,
  cleanGeneratedText,
  excerptAgentFailureOutput,
  sanitizeAgentFailureDetail,
  stripPrefilledReasoningPreamble
} from './commit-message-agent-output'

const emoji = '\u{1F389}'

describe('generated text cleanup', () => {
  it('normalizes CRLF line endings decoded from jcode JSON envelopes', () => {
    const fenced = JSON.stringify({ text: '```text\r\nfix: handle CRLF\r\n```' })
    const multiline = JSON.stringify({ text: 'fix: handle CRLF\r\n\r\nKeep LF in body.' })

    expect(cleanGeneratedCommitMessage(fenced)).toBe('fix: handle CRLF')
    expect(cleanGeneratedCommitMessage(multiline)).toBe('fix: handle CRLF\n\nKeep LF in body.')
    expect(cleanGeneratedText(multiline, 'prose')).toBe('fix: handle CRLF\n\nKeep LF in body.')
  })

  it('unwraps JSON text and removes token and prefilled reasoning output for prose', () => {
    expect(
      cleanGeneratedText(JSON.stringify({ text: 'rewritten draft\n[Tokens] 42' }), 'prose')
    ).toBe('rewritten draft')
    expect(stripPrefilledReasoningPreamble('</think>rewritten draft')).toBe('rewritten draft')
  })

  it('strips enclosing fences that have horizontal whitespace on the fence lines', () => {
    for (const fence of [
      '``` \nfix: body\n```',
      '```text \t\nfix: body\n```',
      '``` text \nfix: body\n  ```'
    ]) {
      expect(cleanGeneratedCommitMessage(fence)).toBe('fix: body')
    }
    expect(cleanGeneratedCommitMessage('```foo bar\nkeep prose fence line\n```')).toBe(
      '```foo bar\nkeep prose fence line\n```'
    )
    expect(cleanGeneratedCommitMessage('```cmd``` inline\nkeep inline code span\n```')).toBe(
      '```cmd``` inline\nkeep inline code span\n```'
    )
  })
})

describe('agent failure excerpts', () => {
  it('cuts before an astral character at excerpt and detail budgets', () => {
    const twoEnd = [
      `${'h'.repeat(99)}${emoji}more`,
      'second',
      'third',
      `${'t'.repeat(129)}${emoji}end`
    ]

    expect(excerptAgentFailureOutput('', `${'a'.repeat(239)}${emoji}tail`)).toBe(
      `${'a'.repeat(239)}…`
    )
    expect(excerptAgentFailureOutput('', twoEnd.join('\n'))).toBe(
      `${'h'.repeat(99)}… … ${'t'.repeat(129)}…`
    )
    expect(sanitizeAgentFailureDetail(`${'b'.repeat(239)}${emoji}tail`)).toBe(
      `${'b'.repeat(239)}...`
    )
  })

  it('drops a leading low surrogate when the tail scan window starts inside a pair', () => {
    const longLastLine = `head\n${emoji}${'e'.repeat(8191)}`

    expect(excerptAgentFailureOutput('', longLastLine)).toBe(
      `head ${emoji}${'e'.repeat(93)}… … ${'e'.repeat(130)}…`
    )
  })

  it('falls back to stdout when stderr contains only ANSI control sequences', () => {
    const esc = String.fromCharCode(27)
    const bel = String.fromCharCode(7)
    const csiOnly = `${esc}[?25l${esc}[2K\r${esc}[?25h`
    const oscAndReset = `${esc}]0;agent${bel}${esc}[0m   \n`
    const longAnsi = `${esc}[0m`.repeat(3000)

    expect(excerptAgentFailureOutput('Error: Not authenticated. Run /login.', csiOnly)).toBe(
      'Error: Not authenticated. Run /login.'
    )
    expect(excerptAgentFailureOutput('Invalid API key', oscAndReset)).toBe('Invalid API key')
    expect(excerptAgentFailureOutput('Rate limit exceeded', longAnsi)).toBe('Rate limit exceeded')
    expect(excerptAgentFailureOutput(`${esc}[0m  `, csiOnly)).toBeNull()
    expect(excerptAgentFailureOutput('stdout error', `${esc}[31mFatal stderr error${esc}[0m`)).toBe(
      'Fatal stderr error'
    )
  })

  it('keeps the head scan window from ending on a split pair', () => {
    const output = `${'\n'.repeat(8190)}x${emoji}${'\n'.repeat(10)}${emoji}${'z'.repeat(8191)}`

    expect(excerptAgentFailureOutput('', output)).toBe(`x … ${'z'.repeat(130)}…`)
  })
})

// Obviously fake, test-only credential shapes.
const fakeAnthropicKey = `sk-ant-${'FAKE-test-only-'.repeat(4)}`
const fakeGithubToken = `ghp_${'0FAKE0TEST0ONLY0'.repeat(5)}`
const fakeOpenAiKey = `sk-proj-${'FAKEtestONLY'.repeat(4)}`

describe('agent failure redaction', () => {
  it('redacts a credential before the excerpt budget could cut it below its pattern', () => {
    const output = `${'a'.repeat(210)} ${fakeAnthropicKey}`

    const excerpt = excerptAgentFailureOutput('', output)

    expect(excerpt).toBe(`${'a'.repeat(210)} [redacted:anthropic-key]`)
    expect(sanitizeAgentFailureDetail(excerpt)).toBe(excerpt)
  })

  it('redacts a credential that straddles the head scan window edge', () => {
    // The token starts 32 code units before the 8192-unit window ends.
    const output = `boom${'\n'.repeat(8156)}${fakeGithubToken}\n${'z'.repeat(9000)}`

    expect(excerptAgentFailureOutput('', output)).toBe(
      `boom [redacted:github-token] … ${'z'.repeat(130)}…`
    )
  })

  it('redacts a credential split by color codes', () => {
    const split = `${fakeOpenAiKey.slice(0, 20)}\u001b[0m${fakeOpenAiKey.slice(20)}`

    expect(excerptAgentFailureOutput('', `failed: ${split}`)).toBe('failed: [redacted:openai-key]')
  })

  it('redacts failure detail tokens while preserving ordinary error prose and env prefixes', () => {
    expect(sanitizeAgentFailureDetail(`auth failed for ${fakeOpenAiKey}`)).toBe(
      'auth failed for [redacted:openai-key]'
    )
    expect(
      sanitizeAgentFailureDetail(
        excerptAgentFailureOutput(
          '',
          'NODE_ENV=production\nfatal: model gpt-5 not found\nhint: run codex login'
        )
      )
    ).toBe('NODE_ENV=production fatal: model gpt-5 not found hint: run codex login')
    expect(sanitizeAgentFailureDetail('error: token: expired, please run codex login')).toBe(
      'error: token: expired, please run codex login'
    )
  })

  it('drops lone surrogates so failure detail is well-formed', () => {
    const detail = sanitizeAgentFailureDetail(`\uDC89tail of a cut ${emoji} error\uD83D`)

    expect(detail).toBe(`tail of a cut ${emoji} error`)
    expect(sanitizeAgentFailureDetail('a\uD800b')).toBe('a b')
  })
})
