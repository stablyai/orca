import { describe, expect, it } from 'vitest'
import {
  AGENT_STATUS_2A_CURRENT_PRODUCER_MODE,
  createAgentStatusLegacyAdapter
} from './agent-status-legacy-adapter'
import type { AgentHookEventPayload } from '../../agent-hook-listener/listener-event'

function statusRow(overrides: Partial<AgentHookEventPayload> = {}): AgentHookEventPayload {
  return {
    paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
    connectionId: null,
    providerSession: {
      key: 'session_id',
      id: '22222222-2222-4222-8222-222222222222'
    },
    payload: {
      state: 'working',
      prompt: 'ship fix',
      agentType: 'claude',
      subagents: [{ id: 'sub-1', state: 'working', startedAt: 1_000 }]
    },
    ...overrides
  }
}

describe('createAgentStatusLegacyAdapter', () => {
  it('deep-freezes fresh status entries and preserves already-frozen shared leaves on subsequent admits', () => {
    const adapter = createAgentStatusLegacyAdapter()
    const first = statusRow()
    expect(adapter.admit('main-status-update', AGENT_STATUS_2A_CURRENT_PRODUCER_MODE, first)).toBe(
      true
    )

    expect(Object.isFrozen(first)).toBe(true)
    expect(Object.isFrozen(first.payload)).toBe(true)
    expect(Object.isFrozen(first.providerSession)).toBe(true)
    expect(Object.isFrozen(first.payload.subagents)).toBe(true)
    expect(Object.isFrozen(first.payload.subagents?.[0])).toBe(true)

    const second: AgentHookEventPayload = {
      ...first,
      worktreeId: 'wt-1',
      payload: first.payload,
      providerSession: first.providerSession
    }
    expect(adapter.admit('main-status-update', AGENT_STATUS_2A_CURRENT_PRODUCER_MODE, second)).toBe(
      true
    )
    expect(Object.isFrozen(second)).toBe(true)
    expect(adapter.view.get(second.paneKey)).toBe(second)
    expect(adapter.view.get(second.paneKey)?.payload).toBe(first.payload)

    // A shallow-frozen external object with unfrozen descendants is still deeply frozen on admit.
    const mutableCommands = ['npm test']
    const shallowFrozenPayload = Object.freeze({
      state: 'working' as const,
      prompt: 'shallow',
      agentType: 'claude' as const,
      backgroundCommands: mutableCommands
    })
    const third = statusRow({
      paneKey: 'tab-2:33333333-3333-4333-8333-333333333333',
      payload: shallowFrozenPayload
    })
    expect(adapter.admit('main-status-update', AGENT_STATUS_2A_CURRENT_PRODUCER_MODE, third)).toBe(
      true
    )
    expect(Object.isFrozen(mutableCommands)).toBe(true)

    // Cyclic graphs still terminate and freeze without a per-admit seen WeakSet.
    const cyclic: AgentHookEventPayload & { self?: unknown } = statusRow({
      paneKey: 'tab-3:44444444-4444-4444-8444-444444444444'
    })
    cyclic.self = cyclic
    expect(adapter.admit('main-status-update', AGENT_STATUS_2A_CURRENT_PRODUCER_MODE, cyclic)).toBe(
      true
    )
    expect(Object.isFrozen(cyclic)).toBe(true)
  })
})
