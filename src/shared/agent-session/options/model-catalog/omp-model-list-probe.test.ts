import { describe, expect, it } from 'vitest'
import { parseOmpModelList } from './omp-model-list-probe'

describe('parseOmpModelList', () => {
  it('extracts models when leading or trailing stdout notices contain braces', () => {
    const stdout = [
      'Extension {telemetry} loaded with {unclosed',
      JSON.stringify({
        models: [
          {
            provider: 'openai',
            id: 'gpt-5',
            name: 'GPT-5',
            contextWindow: 128000
          }
        ]
      }),
      'Notice: update {v2} available'
    ].join('\n')

    expect(parseOmpModelList(stdout)).toEqual([
      {
        id: 'openai/gpt-5',
        label: 'GPT-5',
        description: 'openai',
        contextWindowTokens: 128000
      }
    ])
  })

  it('skips preceding JSON objects without a models array and strips a leading UTF-8 BOM', () => {
    const stdout =
      '\uFEFF{"notice":"update available"}\n' +
      '{"models":[{"provider":"anthropic","id":"claude-sonnet-4","name":"Claude Sonnet 4"}]}'

    expect(parseOmpModelList(stdout)).toEqual([
      {
        id: 'anthropic/claude-sonnet-4',
        label: 'Claude Sonnet 4',
        description: 'anthropic'
      }
    ])
  })

  it('returns an empty list when stdout has no valid models envelope', () => {
    expect(parseOmpModelList('Extension {foo} loaded')).toEqual([])
    expect(parseOmpModelList('{"notice":"ok"}')).toEqual([])
  })
})
