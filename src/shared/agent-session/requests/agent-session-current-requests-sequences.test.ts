import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import type { AgentSessionSubscribeEvent } from '../agent-session-wire'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession,
  type StructuredAgentSessionAction,
  type StructuredAgentSessionState
} from '../view/live-read/structured-agent-session-reducer'
import {
  approval,
  EPOCH,
  marker,
  reply,
  shownPromptIds,
  tailPage
} from './agent-session-current-requests-open.test-fixture'
import type { AgentSessionCurrentRequestsMarker } from './agent-session-current-requests-wire'

const S = 'session-a'

function run(
  state: StructuredAgentSessionState,
  ...actions: StructuredAgentSessionAction[]
): StructuredAgentSessionState {
  return actions.reduce(
    (current, action) => reduceStructuredAgentSession(current, action, 0),
    state
  )
}

function frame(
  sequence: number,
  options: {
    marker?: AgentSessionCurrentRequestsMarker
    items?: AgentJournalRenderItem[]
    actionablePromptIds?: string[]
  } = {}
): AgentSessionSubscribeEvent {
  return {
    type: 'batch',
    sessionId: S,
    batch: {
      cursor: { epoch: EPOCH, sequence },
      items: options.items ?? [],
      removedItemIds: [],
      submissions: []
    },
    fence: 1,
    ...(options.actionablePromptIds ? { actionablePromptIds: options.actionablePromptIds } : {}),
    ...(options.marker ? { currentRequests: options.marker } : {})
  }
}

const opening = (event: AgentSessionSubscribeEvent): StructuredAgentSessionAction => ({
  type: 'event',
  event,
  opensSubscription: true
})
const live = (event: AgentSessionSubscribeEvent): StructuredAgentSessionAction => ({
  type: 'event',
  event
})
const retained = (state: StructuredAgentSessionState) =>
  state.requestMarker !== undefined &&
  state.requestAuthority === undefined &&
  state.currentRequests === undefined

const a1 = approval('a1', 2)
const v1 = marker(S, 'v1')
const hydrated = run(EMPTY_STRUCTURED_AGENT_SESSION, {
  type: 'history-page',
  page: tailPage(S, [reply('r1', 1), a1])
})
const firstMarker = frame(2, { marker: v1 })
const held = run(hydrated, opening(firstMarker))

// Every frame here carries a qualified marker (this session, the frame's own epoch, a supported
// contract) or none, as the live read lets through; unqualified ones are checked apart below.
describe('opening frames and markers, in the orders a host can send them', () => {
  it('the baseline: a whole listed card on the same journal is kept through the marker', () => {
    expect(shownPromptIds(hydrated)).toEqual(['a1'])
    expect(held.requestMarker).toEqual(v1)
    expect(retained(held)).toBe(true)
    expect(shownPromptIds(held)).toEqual(['a1'])
  })

  it('a duplicate or older revision of the same publisher changes nothing', () => {
    const v2 = marker(S, 'v2', { revision: 2 })
    const at2 = run(held, live(frame(3, { marker: v2 })))
    expect(at2.requestMarker).toEqual(v2)
    expect(run(at2, live(frame(4, { marker: v2 }))).currentRequests).toBe(at2.currentRequests)
    const older = run(at2, live(frame(5, { marker: marker(S, 'v1') })))
    expect(older.requestMarker?.version).toBe('v2')
    expect(retained(older)).toBe(true)
  })

  it('a marker that arrives with its own rows, before any row was shown, keeps none', () => {
    const empty = run(EMPTY_STRUCTURED_AGENT_SESSION, {
      type: 'history-page',
      page: tailPage(S, [reply('r1', 1)])
    })
    const next = run(
      empty,
      opening(frame(2, { marker: v1, items: [a1], actionablePromptIds: ['a1'] }))
    )
    expect(next.currentRequests).toEqual([])
    expect(shownPromptIds(next)).toEqual([])
    expect(
      shownPromptIds(run(next, { type: 'requests-complete', marker: v1, items: [a1] }))
    ).toEqual(['a1'])
  })

  it("a reader restart for the same owner keeps retention; a new owner's clears it", () => {
    const sameOwner = run(held, {
      type: 'requests-marker',
      marker: marker(S, 'v2', { revision: 2 })
    })
    expect(sameOwner.requestMarker?.version).toBe('v2')
    expect(retained(sameOwner)).toBe(true)
    const newOwner = run(sameOwner, {
      type: 'requests-marker',
      marker: marker(S, 'v3', { revision: 3, owner: 'owner-b' })
    })
    expect(newOwner.currentRequests).toEqual([])
    expect(newOwner.requestAuthority).toBeUndefined()
  })

  it('a markerless opening, then the first marker on a later frame, qualifies like an opening one', () => {
    const markerless = run(hydrated, opening(frame(2)))
    expect(markerless.requestMarker).toBeUndefined()
    const next = run(markerless, live(frame(3, { marker: v1 })))
    expect(retained(next)).toBe(true)
    expect(shownPromptIds(next)).toEqual(['a1'])
  })
})

// The live read drops these markers before the reducer (see the transport tests); the reducer still
// keeps no history for them on its own, as defence in depth.
describe('the reducer alone, given markers the live read would drop', () => {
  it('an opening batch whose marker is in an unsupported contract opens as markerless', () => {
    const foreign = { ...v1, contract: 'agent-session.current-requests.v0' } as never
    const next = run(hydrated, opening(frame(2, { marker: foreign })))
    expect(next.requestMarker).toBeUndefined()
    expect(next.requestAuthority).toBeUndefined()
    expect(next.currentRequests).toBeUndefined()
    // Markerless is today's older-host path: history decides, as before any marker.
    expect(shownPromptIds(next)).toEqual(['a1'])
  })

  it('a marker whose epoch differs from the frame and journal keeps no history', () => {
    const next = run(hydrated, opening(frame(2, { marker: marker(S, 'v1', { epoch: 'epoch-z' }) })))
    expect(next.currentRequests).toEqual([])
    expect(shownPromptIds(next)).toEqual([])
  })

  it('a first marker on a later frame from another epoch keeps none', () => {
    const markerless = run(hydrated, opening(frame(2)))
    const next = run(markerless, live(frame(3, { marker: marker(S, 'v1', { epoch: 'epoch-z' }) })))
    expect(next.currentRequests).toEqual([])
  })
})
