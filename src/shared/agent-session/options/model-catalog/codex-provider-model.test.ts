import { describe, expect, it } from 'vitest'
import { codexProviderModelId, parseCodexModelId } from './codex-provider-model'

describe('configured Codex model ids', () => {
  it('round-trips a provider and model through text a shell passes unchanged', () => {
    expect(codexProviderModelId('azure', 'gpt-deployment')).toBe(
      'codex-provider:azure/gpt-deployment'
    )
    expect(codexProviderModelId('team/eu west', 'openai/gpt-5')).toBe(
      'codex-provider:team%2Feu%20west/openai/gpt-5'
    )
    expect(parseCodexModelId('codex-provider:team%2Feu%20west/openai/gpt-5')).toEqual({
      provider: 'team/eu west',
      model: 'openai/gpt-5'
    })
    expect(parseCodexModelId('openai/gpt-5')).toEqual({ model: 'openai/gpt-5' })
  })

  it('refuses a provider id in any spelling the catalog would not list', () => {
    for (const id of [
      'codex-provider:gpt-5',
      'codex-provider:/gpt-5',
      'codex-provider:azure/',
      'codex-provider:%61zure/gpt-5',
      'codex-provider:%E0%A4%A/gpt-5',
      'codex-provider:["azure","gpt-5"]'
    ]) {
      expect(() => parseCodexModelId(id)).toThrow('Invalid configured Codex model selection')
    }
  })
})
