import { describe, expect, it } from 'vitest'
import { getAgentSessionOptionLaunchCatalog } from '../agent-session-option-catalog'
import { modelMenuOptions } from './model-menu-options'

describe('modelMenuOptions saved unlisted model', () => {
  it.each([
    ['claude-opus-5-5', 'Opus 5.5'],
    ['claude-opus-5-5[1m]', 'Opus 5.5 (1M context)'],
    ['gateway-a/deepseek-flash', 'gateway-a/deepseek-flash'],
    ['private-deploy-01', 'private-deploy-01']
  ])('names %s as %s', (model, label) => {
    const menu = modelMenuOptions(
      {
        origin: 'probe',
        fetchedAt: 1,
        models: [{ id: 'claude-opus-5-6', label: 'Opus 5.6', isDefault: true, efforts: [] }]
      },
      {
        agent: 'claude',
        surface: 'terminal',
        seed: getAgentSessionOptionLaunchCatalog('claude')!,
        newLaunch: true,
        seedsModel: true,
        saved: { model }
      }
    )
    const choices = menu.descriptors.find((row) => row.id === 'model')?.kind
    expect(
      choices?.type === 'select' && choices.choices.find((c) => c.value === model)?.label
    ).toBe(label)
  })
})
