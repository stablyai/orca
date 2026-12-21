import { describe, expect, it } from 'vitest'
import type {
  AgentHookEventPayload,
  HostTurnRecord
} from '../../../shared/agent-hook-listener/listener-event'
import { carriedTurnEnd } from '../../../shared/agent-status/lifecycle/hook-lead-turn-state'
import { buildRelayHookEnvelope } from './agent-hook-envelope-build'

function event(hostTurn?: HostTurnRecord): AgentHookEventPayload {
  return {
    paneKey: 'tab:leaf',
    connectionId: null,
    hookEventName: 'PostCompact',
    payload: { state: 'done', prompt: '', sessionBoundary: true },
    ...(hostTurn ? { hostTurn } : {})
  }
}

describe('buildRelayHookEnvelope', () => {
  it('marks a turn end carried from a session boundary or another turn key', () => {
    expect(
      buildRelayHookEnvelope(
        event({ owner: 'claude:s1', currentTurnKey: 'turn:2', boundary: true }),
        'claude'
      ).turnEndCarried
    ).toBe(true)
    expect(
      buildRelayHookEnvelope(event({ owner: 'claude:s1', currentTurnKey: 'turn:2' }), 'claude')
        .turnEndCarried
    ).toBe(true)
    expect(
      buildRelayHookEnvelope(
        event({
          owner: 'claude:s1',
          currentTurnKey: 'turn:2',
          completed: { turnKey: 'turn:1', endedAt: 1 }
        }),
        'claude'
      ).turnEndCarried
    ).toBe(true)
    expect(
      buildRelayHookEnvelope(
        event({
          owner: 'claude:s1',
          currentTurnKey: 'turn:2',
          completed: { turnKey: 'turn:2', endedAt: 1 }
        }),
        'claude'
      ).turnEndCarried
    ).toBeUndefined()
    expect(carriedTurnEnd(undefined)).toBe(false)
  })
})
