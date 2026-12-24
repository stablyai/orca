import { describe, expect, it } from 'vitest'
import { parseOmpEnabledModels } from './omp-model-list-probe'

describe('parseOmpEnabledModels', () => {
  it('reads the effective patterns from the config get payload', () => {
    const stdout = JSON.stringify({
      key: 'enabledModels',
      value: ['anthropic/claude-*', 'openrouter/*'],
      type: 'array',
      description: 'Model scope'
    })
    expect(parseOmpEnabledModels(stdout)).toEqual(['anthropic/claude-*', 'openrouter/*'])
  })

  it.each([
    ['a missing value', '{"key":"enabledModels","type":"array"}'],
    ['a non-array value', '{"key":"enabledModels","value":"anthropic/*"}'],
    ['a non-string entry', '{"key":"enabledModels","value":["anthropic/*",1]}'],
    ['invalid json', 'not json']
  ])('returns null for %s', (_name, stdout) => {
    expect(parseOmpEnabledModels(stdout)).toBeNull()
  })
})
