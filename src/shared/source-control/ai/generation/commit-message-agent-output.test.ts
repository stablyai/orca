import { describe, expect, it } from 'vitest'
import {
  cleanGeneratedText,
  excerptAgentFailureOutput,
  sanitizeAgentFailureDetail
} from './commit-message-agent-output'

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
})

describe('review answer cleanup', () => {
  it('keeps a findings object that also has a text field', () => {
    const answer = '{"text":"[]","findings":[{"file":"a.ts","line":1,"title":"Bug"}]}'
    expect(cleanGeneratedText(answer, 'review')).toBe(answer)
  })

  it('keeps text after a quoted [Tokens] line and drops only a trailing usage line', () => {
    const answer = 'Looks off:\n[Tokens] is a label here\nsee line 3\n[Tokens] in: 10 out: 2'
    expect(cleanGeneratedText(answer, 'review')).toBe(
      'Looks off:\n[Tokens] is a label here\nsee line 3'
    )
  })
})
