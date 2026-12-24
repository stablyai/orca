import { describe, expect, it } from 'vitest'
import { isOllamaHeadlessOneShotCommand } from '../../../agent-status/process/ollama-headless-command'
import { cleanGeneratedText } from './commit-message-agent-output'
import { getCommitMessageAgentSpec } from './commit-message-agent-spec'
import { parseOllamaModels } from './commit-message-model-parsers'

describe('Ollama local agent provider', () => {
  it('parses ollama list tables, strips ANSI codes, deduplicates, and marks the first model default', () => {
    const sample = [
      '\u001b[1mNAME                       ID              SIZE      MODIFIED\u001b[0m',
      'qwen2.5-coder:7b           2b0496514337    4.7 GB    2 weeks ago',
      'llama3.2:latest            a80c4f17acd5    2.0 GB    3 days ago',
      'qwen2.5-coder:7b           2b0496514337    4.7 GB    2 weeks ago',
      '   ',
      'invalid model line with spaces'
    ].join('\n')

    expect(parseOllamaModels(sample)).toEqual([
      {
        id: 'qwen2.5-coder:7b',
        label: 'qwen2.5-coder:7b',
        description: '4.7 GB',
        isDefault: true
      },
      {
        id: 'llama3.2:latest',
        label: 'llama3.2:latest',
        description: '2.0 GB'
      }
    ])
  })

  it('wires stdin-delivered headless generation and distinguishes interactive run from one-shot commands', () => {
    const spec = getCommitMessageAgentSpec('ollama')
    expect(spec).toBeDefined()
    expect(spec?.promptDelivery).toBe('stdin')
    expect(spec?.buildArgs({ prompt: 'ignored', model: 'qwen2.5-coder:7b' })).toEqual([
      'run',
      'qwen2.5-coder:7b'
    ])
    expect(spec?.buildArgs({ prompt: 'ignored', model: 'default' })).toEqual(['run', 'llama3.2'])

    // Interactive `ollama run <model>` stays interactive; management and inline-prompt forms are headless.
    expect(isOllamaHeadlessOneShotCommand(['ollama', 'run', 'llama3.2'])).toBe(false)
    expect(isOllamaHeadlessOneShotCommand(['ollama', 'run', '--verbose', 'llama3.2'])).toBe(false)
    expect(isOllamaHeadlessOneShotCommand(['ollama', 'run', '--think', 'qwen3'])).toBe(false)
    expect(isOllamaHeadlessOneShotCommand(['ollama', 'run', '--think', 'qwen3', 'summarize'])).toBe(
      true
    )
    expect(isOllamaHeadlessOneShotCommand(['ollama', 'run', 'llama3.2', '--help'])).toBe(true)
    expect(isOllamaHeadlessOneShotCommand(['ollama', 'run', 'llama3.2', 'summarize'])).toBe(true)
    expect(isOllamaHeadlessOneShotCommand(['ollama', 'list'])).toBe(true)
    expect(isOllamaHeadlessOneShotCommand(['ollama', 'pull', 'llama3.2'])).toBe(true)
    expect(isOllamaHeadlessOneShotCommand(['ollama', 'serve'])).toBe(true)
    expect(isOllamaHeadlessOneShotCommand(['ollama'])).toBe(true)

    // Ollama thinking-model envelope is stripped cleanly in both prose and git modes.
    const thinkingReply =
      'Thinking...\nLet me check the diff.\n...done thinking.\n{"decision":"approve","reason":"ok"}'
    expect(cleanGeneratedText(thinkingReply, 'prose')).toBe('{"decision":"approve","reason":"ok"}')
    expect(
      cleanGeneratedText('Thinking...\nDrafting\n...done thinking.\nfeat: add ollama', 'git')
    ).toBe('feat: add ollama')
    expect(
      cleanGeneratedText(
        '<think>Review the diff.</think>\nThinking through cache invalidation\n\nKeep TTL handling unchanged.',
        'git'
      )
    ).toBe('Thinking through cache invalidation\n\nKeep TTL handling unchanged.')
  })
})
