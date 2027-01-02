import { describe, expect, it } from 'vitest'
import type { AgentSessionModelCatalogResult } from '../../agent-session-model-catalog-wire'
import type { StructuredAgentSessionOptionState } from '../structured-agent-session-options'
import {
  AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID,
  agentDefaultLaunchModel,
  agentDefaultModelPick,
  agentDefaultModelUnconfirmed,
  withoutAgentDefaultModelConsent
} from './agent-default-model-consent'

const GJC_CATALOG: AgentSessionModelCatalogResult = {
  origin: 'probe',
  fetchedAt: 1,
  models: [
    {
      id: 'gajae-code/fixture-preset',
      label: 'Fixture Preset',
      isDefault: true,
      efforts: []
    },
    {
      id: 'anthropic/claude-opus-4-6',
      label: 'Claude Opus 4.6',
      isDefault: false,
      savesAgentDefault: true,
      efforts: []
    }
  ]
}

function optionView(agent: string, catalog = null) {
  const view = {
    catalog,
    record: {
      agent,
      values: {
        model: { value: 'anthropic/claude-opus-4-6', source: 'saved' }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the consent helpers read only agent, values and catalog.
  return view as never as Pick<StructuredAgentSessionOptionState, 'catalog' | 'record'>
}

describe('GJC default-model consent classification', () => {
  it('asks for a concrete launch model from its canonical id without any catalog', () => {
    const catalogs: (AgentSessionModelCatalogResult | undefined)[] = [
      undefined,
      { origin: 'unknown' },
      { origin: 'probe', fetchedAt: 1, listingInProgress: true, models: [] },
      { origin: 'probe', fetchedAt: 1, models: [] }
    ]
    for (const catalog of catalogs) {
      expect(
        agentDefaultLaunchModel(catalog, { model: 'anthropic/claude-opus-4-6' }, 'gajae-code')
      ).toMatchObject({
        id: 'anthropic/claude-opus-4-6',
        label: 'anthropic/claude-opus-4-6',
        savesAgentDefault: true
      })
      expect(
        agentDefaultLaunchModel(catalog, { model: 'gajae-code/fixture-preset' }, 'gajae-code')
      ).toBeUndefined()
    }
    expect(
      agentDefaultLaunchModel(GJC_CATALOG, { model: 'anthropic/claude-opus-4-6' }, 'gajae-code')
    ).toMatchObject({ id: 'anthropic/claude-opus-4-6', label: 'Claude Opus 4.6' })
  })

  it('keeps other agents on their authoritative catalog flags', () => {
    expect(
      agentDefaultLaunchModel(undefined, { model: 'anthropic/claude-opus-4-6' }, 'codex')
    ).toBeUndefined()
    expect(
      agentDefaultLaunchModel(
        { origin: 'probe', fetchedAt: 1, models: [] },
        { model: 'anthropic/claude-opus-4-6' },
        'codex'
      )
    ).toBeUndefined()
    expect(
      agentDefaultLaunchModel(GJC_CATALOG, { model: 'anthropic/claude-opus-4-6' }, 'codex')?.id
    ).toBe('anthropic/claude-opus-4-6')
  })

  it('classifies in-chat picks and unconfirmed saved rows by canonical id without a catalog', () => {
    expect(
      agentDefaultModelPick(optionView('gajae-code'), 'model', 'anthropic/claude-opus-4-6')
    ).toBe('anthropic/claude-opus-4-6')
    expect(
      agentDefaultModelPick(optionView('gajae-code'), 'model', 'gajae-code/fixture-preset')
    ).toBeUndefined()
    expect(agentDefaultModelUnconfirmed(optionView('gajae-code'))).toBe(true)
  })

  it('strips the agreement from create params and reports it', () => {
    const options = { model: 'anthropic/claude-opus-4-6' }
    const stripped = withoutAgentDefaultModelConsent({
      options: { ...options, [AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID]: options.model }
    })
    expect(stripped.consent).toBe('anthropic/claude-opus-4-6')
    expect(stripped.params.options).toEqual(options)
    expect(withoutAgentDefaultModelConsent({ options }).consent).toBeUndefined()
  })
})
