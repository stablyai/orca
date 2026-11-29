import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import type { AgentSessionHistoryPage, AgentSessionSubscribeEvent } from '../agent-session-wire'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession,
  type StructuredAgentSessionAction,
  type StructuredAgentSessionState
} from '../view/live-read/structured-agent-session-reducer'
import {
  approval,
  marker,
  reply,
  shownPromptIds
} from './agent-session-current-requests-open.test-fixture'
import type { AgentSessionCurrentRequestsMarker } from './agent-session-current-requests-wire'

const S = 'session-a'

function page(
  items: AgentJournalRenderItem[],
  epoch = 'epoch-a',
  fence = 1
): AgentSessionHistoryPage {
  const newest = items.at(-1)?.sequence ?? 0
  return {
    sessionId: S,
    epoch,
    fence,
    direction: 'tail',
    items,
    removedItemIds: [],
    submissions: [],
    window: {
      oldest: items[0] ? { epoch, sequence: items[0].sequence } : null,
      newest: items.at(-1) ? { epoch, sequence: newest } : null,
      nextCursor: { epoch, sequence: items[0]?.sequence ?? 0 }
    },
    liveCursor: { epoch, sequence: newest },
    // A current host lists what is still actionable; without it no retention could ever qualify.
    actionablePromptIds: items
      .filter(
        (item) =>
          (item.body.kind === 'approval' || item.body.kind === 'question') &&
          item.body.resolution.state === 'pending'
      )
      .map((item) => item.itemId),
    hasOlder: false,
    hasNewer: false
  }
}

function batch(
  sequence: number,
  currentRequests?: AgentSessionCurrentRequestsMarker,
  extra: { fence?: number | null; items?: AgentJournalRenderItem[]; epoch?: string } = {}
): AgentSessionSubscribeEvent {
  return {
    type: 'batch',
    sessionId: S,
    batch: {
      cursor: { epoch: extra.epoch ?? 'epoch-a', sequence },
      items: extra.items ?? [],
      removedItemIds: [],
      submissions: []
    },
    // Current hosts state the fence on every frame; a test omits it explicitly with null.
    ...(extra.fence === null ? {} : { fence: extra.fence ?? 1 }),
    ...(currentRequests ? { currentRequests } : {})
  }
}

function run(
  state: StructuredAgentSessionState,
  ...actions: StructuredAgentSessionAction[]
): StructuredAgentSessionState {
  return actions.reduce(
    (current, action) => reduceStructuredAgentSession(current, action, 0),
    state
  )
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
const complete = (
  m: AgentSessionCurrentRequestsMarker,
  items: AgentJournalRenderItem[]
): StructuredAgentSessionAction => ({ type: 'requests-complete', marker: m, items })

const pending = approval('a1', 2)
const hydrated = run(EMPTY_STRUCTURED_AGENT_SESSION, {
  type: 'history-page',
  page: page([reply('r1', 1), pending])
})
const foreign = { ...marker(S, 'x1'), contract: 'agent-session.current-requests.v0' } as never

describe('the first marker on the journal the reader opened from', () => {
  it('keeps the history cards (requests undefined) until the first complete answer', () => {
    const opened = run(hydrated, opening(batch(2, marker(S, 'v1'))))
    expect(opened.currentRequests).toBeUndefined()
    expect(opened.requestMarker?.version).toBe('v1')
    expect(opened.requestAuthority).toBeUndefined()
    expect(shownPromptIds(opened)).toEqual(['a1'])
  })

  it('a pending answer keeps the card; an empty answer removes it at once', () => {
    const opened = run(hydrated, opening(batch(2, marker(S, 'v1'))))
    expect(shownPromptIds(run(opened, complete(marker(S, 'v1'), [pending])))).toEqual(['a1'])
    const emptied = run(opened, complete(marker(S, 'v1'), []))
    expect(emptied.currentRequests).toEqual([])
    expect(emptied.requestAuthority?.version).toBe('v1')
    expect(shownPromptIds(emptied)).toEqual([])
  })

  it('a list a reset already cleared stays cleared', () => {
    const cleared = { ...hydrated, currentRequests: [] }
    const opened = run(cleared, opening(batch(2, marker(S, 'v1'))))
    expect(opened.currentRequests).toEqual([])
    expect(shownPromptIds(opened)).toEqual([])
  })

  it('a fence other than the hydrated one shows no old rows', () => {
    const opened = run(hydrated, opening(batch(2, marker(S, 'v1'), { fence: 2 })))
    expect(opened.currentRequests).toEqual([])
    expect(shownPromptIds(opened)).toEqual([])
  })

  it('a snapshot on another epoch shows no rows until its answer', () => {
    const snapshot: AgentSessionSubscribeEvent = {
      type: 'snapshot',
      sessionId: S,
      page: page([approval('b1', 1)], 'epoch-b', 1),
      fence: 1,
      currentRequests: marker(S, 'v1', { epoch: 'epoch-b' })
    }
    const opened = run(hydrated, opening(snapshot))
    expect(opened.epoch).toBe('epoch-b')
    expect(opened.currentRequests).toEqual([])
    expect(shownPromptIds(opened)).toEqual([])
  })
})

describe('a marker in a contract this reader does not speak', () => {
  it('on a snapshot: applies the new page and drops the old marker and authority', () => {
    const qualified = run(
      hydrated,
      opening(batch(2, marker(S, 'v1'))),
      complete(marker(S, 'v1'), [pending])
    )
    const snapshot: AgentSessionSubscribeEvent = {
      type: 'snapshot',
      sessionId: S,
      page: page([reply('r9', 9)], 'epoch-b', 3),
      fence: 3,
      currentRequests: foreign
    }
    const next = run(qualified, opening(snapshot))
    expect(next.epoch).toBe('epoch-b')
    expect(next.fence).toBe(3)
    expect(next.items.map((item) => item.itemId)).toEqual(['r9'])
    expect(next.requestMarker).toBeUndefined()
    expect(next.requestAuthority).toBeUndefined()
    expect(next.currentRequests).toBeUndefined()
  })

  it('on a reset: applies the reset page and drops the old marker and authority', () => {
    const qualified = run(
      hydrated,
      opening(batch(2, marker(S, 'v1'))),
      complete(marker(S, 'v1'), [pending])
    )
    const reset: AgentSessionSubscribeEvent = {
      type: 'reset',
      sessionId: S,
      reset: 'epoch_changed',
      page: page([reply('r9', 9)], 'epoch-c', 4),
      fence: 4,
      currentRequests: foreign
    }
    const next = run(qualified, opening(reset))
    expect(next.epoch).toBe('epoch-c')
    expect(next.items.map((item) => item.itemId)).toEqual(['r9'])
    expect(next.requestMarker).toBeUndefined()
    expect(next.requestAuthority).toBeUndefined()
  })

  it('on a live batch: keeps the request slice and still applies the batch', () => {
    const qualified = run(
      hydrated,
      opening(batch(2, marker(S, 'v1'))),
      complete(marker(S, 'v1'), [pending])
    )
    const next = run(qualified, live(batch(3, foreign, { items: [reply('r3', 3)] })))
    expect(next.cursor?.sequence).toBe(3)
    expect(next.items.map((item) => item.itemId)).toContain('r3')
    expect(next.currentRequests).toBe(qualified.currentRequests)
    expect(next.requestMarker).toBe(qualified.requestMarker)
    expect(next.requestAuthority).toBe(qualified.requestAuthority)
  })

  it('as a reader restart marker: changes nothing', () => {
    const qualified = run(
      hydrated,
      opening(batch(2, marker(S, 'v1'))),
      complete(marker(S, 'v1'), [pending])
    )
    const next = run(qualified, { type: 'requests-marker', marker: foreign })
    expect(next.currentRequests).toBe(qualified.currentRequests)
    expect(next.requestMarker).toBe(qualified.requestMarker)
    expect(next.items).toBe(qualified.items)
  })
})

describe('later markers', () => {
  const qualified = run(
    hydrated,
    opening(batch(2, marker(S, 'v1'))),
    complete(marker(S, 'v1'), [pending])
  )

  it("the same owner's newer revision keeps the list; the old version's answer is ignored", () => {
    const next = run(qualified, live(batch(3, marker(S, 'v2', { revision: 2 }))))
    expect(next.currentRequests).toBe(qualified.currentRequests)
    expect(next.requestAuthority?.version).toBe('v1')
    const late = run(next, complete(marker(S, 'v1'), []))
    expect(late.currentRequests).toBe(qualified.currentRequests)
    const answered = run(next, complete(marker(S, 'v2', { revision: 2 }), []))
    expect(answered.currentRequests).toEqual([])
  })

  it.each([
    ['owner', { owner: 'owner-b' }],
    ['epoch', { epoch: 'epoch-z' }],
    ['publisher', { publisher: 'publisher-b' }]
  ] as const)('a new %s clears the list and its authority', (_name, change) => {
    const next = run(qualified, live(batch(3, marker(S, 'v2', { revision: 2, ...change }))))
    expect(next.currentRequests).toEqual([])
    expect(next.requestAuthority).toBeUndefined()
    expect(shownPromptIds(next)).toEqual([])
  })
})
