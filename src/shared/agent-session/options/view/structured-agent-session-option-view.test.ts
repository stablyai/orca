import { describe, expect, it, vi } from 'vitest'
import { structuredAgentSessionSeedCatalog } from '../model-catalog/structured-agent-session-seed-catalog'
import type { AgentSessionOptionsResult } from '../protocol/agent-session-options-result'
import { createStructuredAgentSessionOptionsReadOwner } from '../reconciliation/structured-agent-session-options-read-owner'
import { createStructuredSessionSelectionController } from '../selection/structured-agent-session-selection-operations'
import {
  applyStructuredAgentSessionModelCatalog,
  applyStructuredAgentSessionOptions,
  createStructuredAgentSessionOptionState
} from '../structured-agent-session-options'
import {
  structuredAgentSessionMessageSelection,
  structuredAgentSessionMessageSendControl,
  structuredAgentSessionOptionView
} from './structured-agent-session-option-view'

const antigravityCatalog = structuredAgentSessionSeedCatalog('antigravity')
const claudeCatalog = structuredAgentSessionSeedCatalog('claude')

describe('structuredAgentSessionOptionView', () => {
  it('overlays explicit standalone effort when no model is requested and keeps model+effort', () => {
    const initial = createStructuredAgentSessionOptionState('antigravity', antigravityCatalog)

    const standalone = structuredAgentSessionOptionView(initial, undefined, {}, { effort: 'xhigh' })
    expect(structuredAgentSessionMessageSelection(standalone)).toEqual({ effort: 'xhigh' })

    const overlaid = structuredAgentSessionOptionView(
      initial,
      { model: 'gemini-4-neon', effort: 'high' },
      {},
      { effort: 'xhigh' }
    )
    expect(structuredAgentSessionMessageSelection(overlaid)).toEqual({
      model: 'gemini-4-neon',
      effort: 'xhigh'
    })

    const withModel = structuredAgentSessionOptionView(
      initial,
      undefined,
      {},
      { model: 'gemini-4-neon', effort: 'xhigh' }
    )
    expect(structuredAgentSessionMessageSelection(withModel)).toEqual({
      model: 'gemini-4-neon',
      effort: 'xhigh'
    })
  })
})

describe('structuredAgentSessionMessageSendControl', () => {
  it('omits selection before host options arrive so saved defaults are not cleared', () => {
    const initial = createStructuredAgentSessionOptionState('antigravity', antigravityCatalog)
    const unpopulated = structuredAgentSessionOptionView(initial, undefined, {})
    expect(structuredAgentSessionMessageSendControl(unpopulated, false)).toEqual({})

    const localPick = structuredAgentSessionOptionView(initial, undefined, { effort: 'low' })
    expect(structuredAgentSessionMessageSendControl(localPick, false)).toEqual({
      options: { effort: 'low' }
    })

    const seeded = structuredAgentSessionOptionView(initial, { effort: 'xhigh' }, {})
    expect(structuredAgentSessionMessageSendControl(seeded, true)).toEqual({
      selection: { effort: 'xhigh' }
    })

    // Unpicked policy fastMode from a catalog pre-read must not override saved host fastMode.
    const claudeWithCatalog = applyStructuredAgentSessionModelCatalog(
      createStructuredAgentSessionOptionState('claude', claudeCatalog),
      claudeCatalog,
      {
        origin: 'probe',
        fetchedAt: 1,
        models: [
          {
            id: 'claude-sonnet-4-6',
            label: 'Claude Sonnet 4.6',
            isDefault: true,
            efforts: [],
            supportsFastMode: true
          }
        ],
        fastModeSupport: { supported: true }
      },
      { newLaunch: false }
    )
    expect(
      structuredAgentSessionMessageSendControl(
        structuredAgentSessionOptionView(claudeWithCatalog, undefined, {}),
        false
      )
    ).toEqual({})
  })

  it('omits selection after markAway until the next options answer restores accepted inputs', async () => {
    vi.useFakeTimers()
    const answer: AgentSessionOptionsResult = {
      models: [],
      current: {
        effort: 'xhigh',
        acceptedInputSources: { effort: 'saved' },
        defaulted: []
      },
      acceptsImages: true
    }
    const seed = () => createStructuredAgentSessionOptionState('antigravity', antigravityCatalog)
    const reader = createStructuredAgentSessionOptionsReadOwner(
      applyStructuredAgentSessionOptions(seed(), antigravityCatalog, answer, { newLaunch: false })
    )

    expect(
      structuredAgentSessionMessageSendControl(
        structuredAgentSessionOptionView(reader.optionStateRef.current, undefined, {}),
        false
      )
    ).toEqual({ selection: { effort: 'xhigh' } })

    reader.markAway()
    expect(
      structuredAgentSessionMessageSendControl(
        structuredAgentSessionOptionView(reader.optionStateRef.current, undefined, {}),
        false
      )
    ).toEqual({})

    const detach = reader.attach({
      owner: ['antigravity', 'session-1'],
      reset: [],
      sessionId: 'session-1',
      fence: 1,
      seed,
      controller: createStructuredSessionSelectionController(() => {}),
      eligible: true,
      optionCatalog: antigravityCatalog,
      newLaunch: false,
      coherentCatalog: false,
      authority: () => 'host',
      isCurrent: () => true,
      request: async () => structuredClone(answer)
    })
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(
        structuredAgentSessionMessageSendControl(
          structuredAgentSessionOptionView(reader.optionStateRef.current, undefined, {}),
          false
        )
      ).toEqual({ selection: { effort: 'xhigh' } })
    } finally {
      detach()
      vi.useRealTimers()
    }
  })
})
