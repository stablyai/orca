import { describe, expect, it } from 'vitest'
import { getAgentSessionOptionCatalog } from '../../../agent-session/options/agent-session-option-catalog'
import { createStructuredAgentSessionOptionState } from '../../../agent-session/options/structured-agent-session-options'
import { structuredAgentSessionOptionSnapshot } from '../../../agent-session/options/view/structured-agent-session-option-snapshot'
import { canToggleNativeChat } from '../../native-chat-availability'
import { createNativeChatSessionOptionRecord } from './native-chat-session-option-state'
import {
  buildNativeChatSessionOptionSnapshot,
  withTrackedNativeChatModel
} from './native-chat-session-option-snapshot'

describe('Muse native chat options', () => {
  it('exposes effort without any model row or tracked model', () => {
    const catalog = getAgentSessionOptionCatalog('muse')!
    const snapshot = buildNativeChatSessionOptionSnapshot({
      catalog,
      models: [],
      record: createNativeChatSessionOptionRecord('muse'),
      mode: 'live',
      modelLabel: 'Model',
      liveTransport: 'agent-session'
    })
    expect(snapshot.map((option) => option.id)).toEqual(['effort'])
  })

  it('exposes effort in the structured snapshot without a tracked model', () => {
    const state = {
      ...createStructuredAgentSessionOptionState('muse', getAgentSessionOptionCatalog('muse')),
      catalogSource: 'live' as const
    }
    expect(structuredAgentSessionOptionSnapshot(state).map((option) => option.id)).toContain(
      'effort'
    )
  })

  it('keeps empty-catalog agents without the opt-in free of model-independent controls', () => {
    const snapshot = buildNativeChatSessionOptionSnapshot({
      catalog: getAgentSessionOptionCatalog('omp')!,
      models: [],
      record: createNativeChatSessionOptionRecord('omp'),
      mode: 'live',
      modelLabel: 'Model',
      liveTransport: 'agent-session'
    })
    expect(snapshot).toEqual([])
  })

  it('keeps effort on a tracked unlisted Muse model', () => {
    const catalog = getAgentSessionOptionCatalog('muse')!
    const models = withTrackedNativeChatModel(catalog, [], {
      agent: 'muse',
      model: { value: 'm-1', source: 'reported' }
    })
    expect(models[0]?.options.map((option) => option.id)).toEqual(['effort'])
  })

  it('does not give suffixed Cursor stand-ins composed effort controls', () => {
    const catalog = getAgentSessionOptionCatalog('cursor')!
    const models = withTrackedNativeChatModel(catalog, [], {
      agent: 'cursor',
      model: { value: 'cursor-grok-4.6-high', source: 'reported' }
    })
    expect(models[0]?.options.some((option) => option.apply.composedIntoModel)).toBe(false)
  })

  it('lets readable Muse sessions toggle native chat', () => {
    const input = { contentType: 'terminal', launchAgent: 'muse' } as const
    expect(canToggleNativeChat({ ...input, nativeChatTranscriptIsLocalReadable: true })).toBe(true)
    expect(canToggleNativeChat(input)).toBe(false)
  })
})
