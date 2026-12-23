import { describe, expect, it } from 'vitest'
import { parseClaudeModelList } from './claude-model-list-probe'
import { claudeModelListing } from './claude-model-list.test-fixture'
import { modelPickerSections } from './legacy-agent-models'
import {
  searchAgentPickerModels,
  searchAgentPickerSetups
} from '../../../agent-launch/picker/agent-launch-picker-search'
import type { AgentPickerEntry } from '../../../agent-launch/picker/agent-launch-picker'
import { nativeChatSessionOptionDescriptors } from '../../../native-chat/input/session-options/native-chat-session-option-snapshot'
import { getAgentSessionOptionLaunchCatalog } from '../agent-session-option-catalog'

const CLAUDE_MODELS = [
  { id: 'claude-opus-5-5', resolvedModel: 'claude-opus-5-5', isDefault: true },
  { id: 'opus', resolvedModel: 'claude-opus-5-5' },
  { id: 'opusplan', resolvedModel: 'claude-opus-5-5' },
  { id: 'claude-sonnet-4-5', resolvedModel: 'claude-sonnet-4-5' }
] as const

const CODEX_MODELS = [
  { id: 'gpt-6-sol' },
  { id: 'gpt-6.2-sol', isDefault: true },
  { id: 'gpt-5-mini' }
] as const

describe('modelPickerSections', () => {
  it('compares Claude releases across ID formats without promoting redirected aliases', () => {
    const models = parseClaudeModelList(
      claudeModelListing([
        { value: 'claude-3-5-sonnet-20241022' },
        { value: 'claude-sonnet-5' },
        { value: 'claude-opus-5', resolvedModel: 'claude-opus-5' },
        { value: 'claude-opus-5-5', resolvedModel: 'claude-opus-5' }
      ])
    )
    const { rows, legacy } = modelPickerSections({ agent: 'claude', models, expanded: true })
    expect(rows.map((row) => row.id)).toEqual(['claude-sonnet-5', 'claude-opus-5'])
    expect(legacy?.rows.map((row) => row.id)).toEqual([
      'claude-3-5-sonnet-20241022',
      'claude-opus-5-5'
    ])
    // A pinned older release leaves the fold, and the rest of the fold keeps its order.
    const pinned = ['claude-3-5-sonnet-20241022']
    const pins = modelPickerSections({ agent: 'claude', models, expanded: true, pinned })
    expect(pins.rows.map((row) => row.id)).toEqual(pinned)
    expect(pins.legacy?.rows.map((row) => row.id)).toEqual([
      'claude-sonnet-5',
      'claude-opus-5',
      'claude-opus-5-5'
    ])
  })

  it('hides covered aliases unless current, folds legacy rows while browsing, and expands them on demand', () => {
    const collapsed = modelPickerSections({
      agent: 'claude',
      models: CLAUDE_MODELS,
      current: 'claude-opus-5-5',
      expanded: false
    })
    expect(collapsed.rows.map((row) => row.id)).toEqual(['claude-opus-5-5', 'claude-sonnet-4-5'])
    expect(collapsed.legacy).toEqual({ rows: [], count: 1 })

    const expanded = modelPickerSections({
      agent: 'claude',
      models: CLAUDE_MODELS,
      current: 'opus',
      expanded: true
    })
    expect(expanded.rows.map((row) => row.id)).toEqual([
      'claude-opus-5-5',
      'opus',
      'claude-sonnet-4-5'
    ])
    expect(expanded.legacy?.count).toBe(1)
    expect(expanded.legacy?.rows.map((row) => ({ id: row.id, legacy: row.legacy }))).toEqual([
      { id: 'opusplan', legacy: true }
    ])
  })

  it('never folds provider-routed Claude models as legacy aliases', () => {
    const ids = [
      'claude-sonnet-5-5',
      'provider-a/claude-sonnet-5-5',
      'provider-b/claude-sonnet-5-5'
    ]
    const sections = modelPickerSections({
      agent: 'claude',
      models: ids.map((id) => ({ id, resolvedModel: 'claude-sonnet-5-5' })),
      expanded: false
    })
    expect(sections.rows.map((row) => row.id)).toEqual(ids)
    expect(sections.legacy).toBeNull()
  })

  it('orders legacy rows last with legacy: true and drops the fold when searching', () => {
    const searched = modelPickerSections({
      agent: 'codex',
      models: CODEX_MODELS,
      query: 'gpt',
      expanded: false
    })
    expect(searched.legacy).toBeNull()
    expect(searched.rows.map((row) => ({ id: row.id, legacy: row.legacy }))).toEqual([
      { id: 'gpt-6.2-sol', legacy: undefined },
      { id: 'gpt-6-sol', legacy: true },
      { id: 'gpt-5-mini', legacy: true }
    ])
  })

  it('never folds a Codex model newer than the oldest one it keeps', () => {
    // Codex's own model/list order; new launches carry no configured default.
    const listed = [
      'gpt-6.2-sol',
      'gpt-6.2-astra',
      'gpt-6.1-terra',
      'gpt-6.1-sol',
      'gpt-6-astra',
      'gpt-6-sol',
      'gpt-6-luna',
      'gpt-5.6-luna'
    ].map((id) => ({ id }))
    const sections = modelPickerSections({ agent: 'codex', models: listed, expanded: true })
    expect(sections.rows.map((row) => row.id)).toEqual([
      'gpt-6.2-sol',
      'gpt-6.2-astra',
      'gpt-6.1-terra',
      'gpt-6.1-sol',
      'gpt-6-luna'
    ])
    expect(sections.legacy?.rows.map((row) => row.id)).toEqual([
      'gpt-6-astra',
      'gpt-6-sol',
      'gpt-5.6-luna'
    ])
  })

  it('lists pins first in pin order and folds every other model while browsing', () => {
    const models = ['gpt-6.2-sol', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol'].map((id) => ({ id }))
    const sections = (pinned: string[], options: { expanded?: boolean; query?: string } = {}) =>
      modelPickerSections({ agent: 'codex', models, pinned, ...options })
    const pins = ['gpt-6-sol', 'gone', 'gpt-6.2-sol']

    // A pinned legacy model is a plain top row, and a pin the agent no longer lists is skipped.
    expect(sections(pins)).toEqual({
      rows: [{ id: 'gpt-6-sol' }, { id: 'gpt-6.2-sol' }],
      legacy: { rows: [], count: 2 }
    })
    expect(sections(pins, { expanded: true }).legacy).toEqual({
      rows: [{ id: 'gpt-6-luna' }, { id: 'gpt-5.6-sol', legacy: true }],
      count: 2
    })
    expect(sections(pins, { query: 'gpt' })).toEqual({
      rows: [
        { id: 'gpt-6.2-sol' },
        { id: 'gpt-6-luna' },
        { id: 'gpt-6-sol', legacy: true },
        { id: 'gpt-5.6-sol', legacy: true }
      ],
      legacy: null
    })
    expect(sections(['gone'])).toEqual({
      rows: [{ id: 'gpt-6.2-sol' }, { id: 'gpt-6-luna' }],
      legacy: { rows: [], count: 2 }
    })
  })

  it('agrees between raw agent classification and pre-classified picker choices', () => {
    const raw = modelPickerSections({
      agent: 'codex',
      models: CODEX_MODELS,
      query: 'gpt'
    })
    const preclassified = modelPickerSections({
      models: [
        { value: 'gpt-6-sol', legacy: true as const },
        { value: 'gpt-6.2-sol' },
        { value: 'gpt-5-mini', isLegacy: true as const }
      ],
      query: 'gpt'
    })
    expect(preclassified.rows.map((row) => ({ id: row.value, legacy: row.legacy }))).toEqual(
      raw.rows.map((row) => ({ id: row.id, legacy: row.legacy }))
    )
    expect(preclassified.legacy).toBeNull()
  })

  it('counts collapsed legacy rows without cloning them', () => {
    let labelReads = 0
    const collapsedLegacy = {
      id: 'gpt-6-sol',
      isLegacy: true as const,
      get label() {
        labelReads += 1
        return 'GPT 6 Sol'
      }
    }
    const collapsed = modelPickerSections({
      models: [{ id: 'gpt-6.2-sol', label: 'GPT 6.2 Sol' }, collapsedLegacy],
      expanded: false
    })
    expect(collapsed.legacy).toEqual({ rows: [], count: 1 })
    expect(labelReads).toBe(0)

    const expanded = modelPickerSections({
      models: [{ id: 'gpt-6.2-sol', label: 'GPT 6.2 Sol' }, collapsedLegacy],
      expanded: true
    })
    expect(expanded.legacy?.rows).toHaveLength(1)
    expect(labelReads).toBe(1)
  })

  it('produces the same searched order across modelPickerSections, native chat snapshot, and launch/switcher search', () => {
    const interleaved = [
      { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', isDefault: true, efforts: [] },
      { id: 'gpt-6-sol', label: 'GPT-6-Sol', isDefault: false, efforts: [] },
      { id: 'gpt-6-luna', label: 'GPT-6-Luna', isDefault: false, efforts: [] },
      { id: 'gpt-5.6-sol', label: 'GPT-5.6-Sol', isDefault: false, efforts: [] }
    ]
    const expectedOrder = ['gpt-6.2-sol', 'gpt-6-luna', 'gpt-6-sol', 'gpt-5.6-sol']
    const selectedLegacy = 'gpt-6-sol'

    // 1. Direct modelPickerSections (launch settings, mobile bot page, single-agent setup)
    const direct = modelPickerSections({
      agent: 'codex',
      models: interleaved,
      current: selectedLegacy,
      query: 'gpt'
    })
    expect(direct.rows.map((row) => row.id)).toEqual(expectedOrder)
    expect(direct.rows.filter((row) => row.legacy).map((row) => row.id)).toEqual([
      'gpt-6-sol',
      'gpt-5.6-sol'
    ])

    // 2. Native chat session option snapshot -> modelPickerSections (Chat composer pill & Mobile chat search)
    const catalog = getAgentSessionOptionLaunchCatalog('codex')
    if (!catalog) {
      throw new Error('Expected codex launch catalog')
    }
    const snapshot = nativeChatSessionOptionDescriptors({
      agent: 'codex',
      catalog,
      models: interleaved.map((m) => ({
        id: m.id,
        label: m.label,
        isDefault: m.isDefault,
        options: []
      })),
      mode: 'live',
      modelLabel: 'Model',
      liveTransport: 'agent-session',
      model: { currentId: selectedLegacy, valueSource: 'default', tracked: undefined },
      controls: [],
      values: {},
      modelIsCliDefault: false
    })
    const modelDescriptor = snapshot[0]
    expect(modelDescriptor.kind.type).toBe('select')
    const chatChoices = modelDescriptor.kind.type === 'select' ? modelDescriptor.kind.choices : []
    const chatSections = modelPickerSections({
      models: chatChoices,
      current: selectedLegacy,
      query: 'gpt'
    })
    expect(chatSections.rows.map((row) => row.value)).toEqual(expectedOrder)
    expect(chatSections.rows.filter((row) => row.legacy).map((row) => row.value)).toEqual([
      'gpt-6-sol',
      'gpt-5.6-sol'
    ])
    // Browsing with a selected legacy model keeps it in legacy (never hidden, never promoted above current).
    const chatBrowsing = modelPickerSections({
      models: chatChoices,
      current: selectedLegacy,
      expanded: true
    })
    expect(chatBrowsing.rows.map((row) => row.value)).toEqual(['gpt-6.2-sol', 'gpt-6-luna'])
    expect(chatBrowsing.legacy?.rows.map((row) => ({ id: row.value, legacy: row.legacy }))).toEqual(
      [
        { id: 'gpt-6-sol', legacy: true },
        { id: 'gpt-5.6-sol', legacy: true }
      ]
    )

    // 3. Launch picker / in-chat switcher search & tab-bar omnibox search
    const entry: AgentPickerEntry = {
      agent: 'codex',
      label: 'Codex',
      rows: [],
      surfaces: ['chat'],
      defaultSurface: 'chat',
      terminal: {},
      structured: {},
      catalog: { origin: 'probe', fetchedAt: 1, models: interleaved },
      catalogRead: 'settled'
    }
    const pickerMatches = searchAgentPickerModels([entry], 'gpt')
    expect(pickerMatches.map((setup) => setup.model.id)).toEqual(expectedOrder)
    expect(pickerMatches.filter((setup) => setup.model.isLegacy).map((s) => s.model.id)).toEqual([
      'gpt-6-sol',
      'gpt-5.6-sol'
    ])
    const omniboxMatches = searchAgentPickerSetups([entry], 'gpt')
    expect(omniboxMatches.map((setup) => setup.model.id)).toEqual(expectedOrder)
  })

  it('orders legacy models inside each named agent list without pulling them behind other agents', () => {
    const codex: AgentPickerEntry = {
      agent: 'codex',
      label: 'Codex',
      rows: [],
      surfaces: ['chat'],
      defaultSurface: 'chat',
      terminal: {},
      structured: {},
      catalog: {
        origin: 'probe',
        fetchedAt: 1,
        models: [
          { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', isDefault: true, efforts: [] },
          { id: 'gpt-6-sol', label: 'GPT-6-Sol', isDefault: false, efforts: [] },
          { id: 'gpt-6-luna', label: 'GPT-6-Luna', isDefault: false, efforts: [] }
        ]
      },
      catalogRead: 'settled'
    }
    const cursor: AgentPickerEntry = {
      ...codex,
      agent: 'cursor',
      label: 'Cursor',
      catalog: {
        origin: 'probe',
        fetchedAt: 1,
        models: [{ id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex', isDefault: false, efforts: [] }]
      }
    }
    const results = searchAgentPickerModels([codex, cursor], 'codex')
    expect(results.map((setup) => `${setup.entry.agent}:${setup.model.id}`)).toEqual([
      'codex:gpt-6.2-sol',
      'codex:gpt-6-luna',
      'codex:gpt-6-sol',
      'cursor:gpt-5.3-codex'
    ])
  })
})
