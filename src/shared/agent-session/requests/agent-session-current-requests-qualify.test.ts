import { describe, expect, it } from 'vitest'
import type { AgentSessionSubscribeEvent } from '../agent-session-wire'
import { marker, openingBatch } from './agent-session-current-requests-open.test-fixture'
import { qualifyRequestMarker } from './agent-session-current-requests-reader'

const S = 'session-a'

describe('qualifying a frame', () => {
  it('returns a frame without a marker as the same object', () => {
    const frame: AgentSessionSubscribeEvent = {
      type: 'batch',
      sessionId: S,
      batch: {
        cursor: { epoch: 'epoch-a', sequence: 1 },
        items: [],
        removedItemIds: [],
        submissions: []
      }
    }
    expect(qualifyRequestMarker(frame, S)).toBe(frame)
  })

  it('returns a qualified frame as the same object, and copies only to drop a marker', () => {
    const qualified = openingBatch(S, 2, marker(S, 'v1'))
    expect(qualifyRequestMarker(qualified, S)).toBe(qualified)
    const foreign = openingBatch(S, 2, marker('session-other', 'x1'))
    const dropped = qualifyRequestMarker(foreign, S)
    expect(dropped).not.toBe(foreign)
    expect(dropped && 'currentRequests' in dropped).toBe(false)
  })
})
