import { describe, expect, it } from 'vitest'
import {
  getAgentSessionOptionCatalog,
  mergeDiscoveredAuthoritativeModels
} from '../../../agent-session/options/agent-session-option-catalog'
import type { CatalogOption } from '../../../agent-session/options/catalog-providers/agent-session-option-catalog-types'
import {
  catalogModelsFromModelDiscovery,
  mergeDiscoveredCatalogModels
} from './native-chat-discovered-catalog-models'

const effortValues = (options: readonly CatalogOption[]): string[] | undefined => {
  const effort = options.find((option) => option.id === 'effort')
  return effort?.kind.type === 'select'
    ? effort.kind.choices.map((choice) => choice.value)
    : undefined
}

const listing = (models: readonly Record<string, unknown>[]): string => JSON.stringify({ models })

describe('catalogModelsFromModelDiscovery', () => {
  it('builds an omp row effort menu from that row own thinking ladder', () => {
    const models = catalogModelsFromModelDiscovery('omp', {
      success: true,
      catalogOrigin: 'probe',
      models: [
        {
          id: 'acme/x',
          label: 'Acme X',
          thinkingLevels: [
            { id: 'low', label: 'Low' },
            { id: 'high', label: 'High' }
          ]
        },
        { id: 'acme/y', label: 'Acme Y' }
      ]
    })
    expect(models?.map((model) => effortValues(model.options))).toEqual([
      ['low', 'high'],
      // A row that states no ladder falls back to every level.
      ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'auto']
    ])
  })

  it('leaves an agent whose catalog builds no row menus without options', () => {
    // grok has no modelOptionsFromListing; its menus come from the seed, not the listing.
    const models = catalogModelsFromModelDiscovery('grok', {
      success: true,
      catalogOrigin: 'probe',
      models: [{ id: 'grok-4.7', label: 'Grok 4.7' }]
    })
    expect(models?.map((model) => model.options)).toEqual([[]])
  })

  it('still builds claude own options from its listing', () => {
    const models = catalogModelsFromModelDiscovery('claude', {
      success: true,
      catalogOrigin: 'probe',
      models: [
        {
          id: 'claude-opus-5-5',
          label: 'Opus 5.5',
          thinkingLevels: [{ id: 'high', label: 'High' }],
          supportsFastMode: true
        }
      ]
    })
    expect(models?.[0]?.options.map((option) => option.id)).toEqual(['effort', 'fastMode'])
  })
})

describe('mergeDiscoveredAuthoritativeModels', () => {
  const effortMenu: CatalogOption[] = [
    {
      id: 'effort',
      label: 'Thinking',
      kind: { type: 'select', choices: [{ value: 'low', label: 'Low' }], defaultValue: '' },
      apply: {}
    }
  ]

  it('keeps the menus a listing gave a row the seed does not carry', () => {
    const merged = mergeDiscoveredAuthoritativeModels(
      [],
      [{ id: 'acme/x', label: 'Acme X', options: effortMenu }]
    )
    expect(effortValues(merged[0]!.options)).toEqual(['low'])
  })

  it('still inherits the seed menus for a row the listing left bare', () => {
    // grok's path: a non-empty seed supplies the menu, so its behavior is unchanged.
    const merged = mergeDiscoveredAuthoritativeModels(
      [{ id: 'grok-4.7', label: 'Grok 4.7', isDefault: true, options: effortMenu }],
      [{ id: 'grok-4.9', label: 'Grok 4.9', options: [] }]
    )
    expect(effortValues(merged[0]!.options)).toEqual(['low'])
  })

  it('still prefers the seed menus for a row both carry', () => {
    const merged = mergeDiscoveredAuthoritativeModels(
      [{ id: 'acme/x', label: 'Acme X', options: effortMenu }],
      [{ id: 'acme/x', label: 'Acme X', options: [] }]
    )
    expect(effortValues(merged[0]!.options)).toEqual(['low'])
  })
})

describe('omp discovery end to end', () => {
  it('carries each listed model own ladder through to the merged picker rows', () => {
    const probe = getAgentSessionOptionCatalog('omp')!.listModels!.parse(
      listing([
        { provider: 'acme', id: 'x', name: 'Acme X', thinking: ['low', 'high'] },
        { provider: 'acme', id: 'y', name: 'Acme Y' }
      ])
    )
    const discovered = catalogModelsFromModelDiscovery('omp', {
      success: true,
      catalogOrigin: 'probe',
      models: probe
    })
    const merged = mergeDiscoveredCatalogModels(
      'omp',
      getAgentSessionOptionCatalog('omp')!,
      discovered!
    )
    expect(merged.map((model) => effortValues(model.options))).toEqual([
      ['low', 'high'],
      ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'auto']
    ])
  })
})
