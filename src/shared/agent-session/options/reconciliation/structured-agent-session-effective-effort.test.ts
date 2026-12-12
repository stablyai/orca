import { describe, expect, it } from 'vitest'
import type { AgentSessionModelCatalogResult } from '../../agent-session-model-catalog-wire'
import type { AgentSessionModelOption } from '../model-catalog/agent-session-model-option'
import { savedEffectiveEffort } from './structured-agent-session-effective-effort'

const levels = (values: string[]) => values.map((value) => ({ value, label: value }))
const row = (
  id: string,
  efforts: string[],
  extra: Partial<AgentSessionModelOption> = {}
): AgentSessionModelOption => ({
  id,
  label: id,
  isDefault: false,
  efforts: levels(efforts),
  ...extra
})

const MODELS = [
  row('neon', ['low', 'medium', 'high', 'xhigh']),
  row('carbon', ['low', 'medium', 'high']),
  row('opus', ['low', 'high'], {
    resolvedModel: 'claude-opus-5-5',
    chatEfforts: levels(['ultracode'])
  }),
  row('haiku', []),
  row('unprobed', [], { effortsKnown: false }),
  row('gpt-5.3-codex', ['high', 'extra-high'])
]

const LISTING = {
  inventory: {
    origin: 'probe',
    models: MODELS,
    fetchedAt: 0
  } satisfies AgentSessionModelCatalogResult,
  listedModelIds: MODELS.map((model) => model.id)
}
const effective = (
  model: string,
  effort: string,
  agent: string,
  listing: Parameters<typeof savedEffectiveEffort>[2] = LISTING
) => savedEffectiveEffort({ model, effort }, agent, listing)

describe('savedEffectiveEffort', () => {
  it("drops an effort the saved model's listed row lacks", () => {
    expect(effective('carbon', 'xhigh', 'antigravity')).toBe(undefined)
    expect(effective('haiku', 'high', 'claude')).toBe(undefined)
    expect(effective('gpt-5.3-codex', 'xhigh', 'codex')).toBe(undefined)
  })

  it("keeps an effort the row lists, chat-only levels, alias rows and Cursor's spelling included", () => {
    expect(effective('carbon', 'high', 'antigravity')).toBe('high')
    expect(effective('claude-opus-5-5', 'ultracode', 'claude')).toBe('ultracode')
    expect(effective('gpt-5.3-codex', 'xhigh', 'cursor')).toBe('xhigh')
  })

  it('keeps the pick without listing evidence: Pi, unprobed, unlisted or unverified models', () => {
    expect(effective('carbon', 'xhigh', 'pi')).toBe('xhigh')
    expect(effective('unprobed', 'max', 'codex')).toBe('max')
    expect(effective('other', 'max', 'codex')).toBe('max')
    expect(
      effective('carbon', 'xhigh', 'antigravity', {
        inventory: { origin: 'unknown' },
        listedModelIds: []
      })
    ).toBe('xhigh')
    expect(
      effective('carbon', 'xhigh', 'antigravity', { ...LISTING, listedModelIds: undefined })
    ).toBe('xhigh')
    expect(
      effective('carbon', 'xhigh', 'antigravity', { ...LISTING, listedModelIds: ['neon'] })
    ).toBe('xhigh')
  })
})
