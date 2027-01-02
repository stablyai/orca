import { describe, expect, it } from 'vitest'
import { resolveAgentSessionOptionLaunch } from '../launch/agent-session-option-launch'
import {
  catalogWithoutCodexProviderModels,
  codexProviderModelId,
  parseCodexModelId
} from './codex-provider-model'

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

  it('launches a terminal on the provider, quoted where TOML would misread its id', () => {
    const args = (model: string) =>
      resolveAgentSessionOptionLaunch('codex', { model }, [], false).args
    expect(args('codex-provider:azure/gpt-5')).toEqual([
      '-m',
      'gpt-5',
      '-c',
      'model_provider=azure'
    ])
    expect(args('codex-provider:team%2Feu%20west/gpt-5')).toEqual([
      '-m',
      'gpt-5',
      '-c',
      'model_provider="team/eu west"'
    ])
    expect(args('gpt-5')).toEqual(['-m', 'gpt-5'])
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

  it('tells an older client nothing is listed yet, not that the account is signed out', () => {
    const row = { id: 'codex-provider:local/own', label: 'own', isDefault: false, efforts: [] }
    const catalog = { origin: 'probe' as const, models: [row], fetchedAt: 1 }
    expect(catalogWithoutCodexProviderModels(catalog)).toEqual({ origin: 'unknown' })
    expect(catalogWithoutCodexProviderModels({ ...catalog, listingInProgress: true })).toEqual({
      origin: 'unknown',
      listingInProgress: true
    })
  })
})
