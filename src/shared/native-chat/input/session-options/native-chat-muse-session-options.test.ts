import { describe, expect, it } from 'vitest'
import { getAgentSessionOptionCatalog } from '../../../agent-session/options/agent-session-option-catalog'
import { canToggleNativeChat } from '../../native-chat-availability'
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
      record: { agent: 'muse', valuesByModel: {} } as never,
      mode: 'live',
      modelLabel: 'Model',
      liveTransport: 'agent-session'
    })
    expect(snapshot.map((option) => option.id)).toEqual(['effort'])
  })

  it('does not give suffixed Cursor stand-ins composed effort controls', () => {
    const catalog = getAgentSessionOptionCatalog('cursor')!
    const models = withTrackedNativeChatModel(catalog, [], {
      agent: 'cursor',
      model: { value: 'cursor-grok-4.6-high', source: 'reported' } as never
    })
    expect(models[0]?.options.some((option) => option.apply.composedIntoModel)).toBe(false)
  })

  it('lets readable Muse sessions toggle native chat', () => {
    const input = { contentType: 'terminal', launchAgent: 'muse' } as const
    expect(canToggleNativeChat({ ...input, nativeChatTranscriptIsLocalReadable: true })).toBe(true)
    expect(canToggleNativeChat(input)).toBe(false)
  })
})
