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
  marker,
  openChat,
  reply,
  settle,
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
    fence?: number | null
    actionablePromptIds?: string[]
  } = {}
): AgentSessionSubscribeEvent {
  return {
    type: 'batch',
    sessionId: S,
    batch: {
      cursor: { epoch: 'epoch-a', sequence },
      items: options.items ?? [],
      removedItemIds: [],
      submissions: []
    },
    ...(options.fence === null ? {} : { fence: options.fence ?? 1 }),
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

function urlApproval(itemId: string, sequence: number): AgentJournalRenderItem {
  const base = approval(itemId, sequence)
  return {
    ...base,
    body: { ...base.body, subject: { kind: 'url', url: 'https://example.invalid/sign-in' } }
  } as AgentJournalRenderItem
}

function question(itemId: string, sequence: number): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt: sequence,
    body: {
      kind: 'question',
      question: 'Which one?',
      options: [],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    }
  }
}

const v1 = marker(S, 'v1')
const hydrate = (items: AgentJournalRenderItem[], actionable?: string[]) =>
  run(EMPTY_STRUCTURED_AGENT_SESSION, {
    type: 'history-page',
    page: tailPage(S, items, actionable === undefined ? {} : { actionablePromptIds: actionable })
  })
const retained = (state: StructuredAgentSessionState) =>
  state.requestMarker !== undefined &&
  state.requestAuthority === undefined &&
  state.currentRequests === undefined

describe('which first markers keep history', () => {
  it('an opening batch without a fence, on a journal whose fence is known, keeps none', () => {
    const next = run(hydrate([approval('a1', 2)]), opening(frame(2, { marker: v1, fence: null })))
    expect(next.currentRequests).toEqual([])
    expect(shownPromptIds(next)).toEqual([])
  })

  it('a journal whose fence is unknown (null) keeps none, whatever the frame says', () => {
    const unfenced = run(EMPTY_STRUCTURED_AGENT_SESSION, {
      type: 'history-page',
      page: { ...tailPage(S, [approval('a1', 2)]), fence: undefined }
    })
    expect(unfenced.fence).toBeNull()
    const next = run(unfenced, opening(frame(2, { marker: v1 })))
    expect(next.currentRequests).toEqual([])
  })

  it('a direct requests-marker with no prior marker admits no history rows', () => {
    const next = run(hydrate([approval('a1', 2)]), { type: 'requests-marker', marker: v1 })
    expect(next.currentRequests).toEqual([])
    expect(shownPromptIds(next)).toEqual([])
  })

  it('a direct requests-marker on another journal epoch is ignored', () => {
    const held = run(hydrate([approval('a1', 2)]), opening(frame(2, { marker: v1 })))
    const next = run(held, {
      type: 'requests-marker',
      marker: marker(S, 'v2', { revision: 2, epoch: 'epoch-z' })
    })
    expect(next).toBe(held)
  })

  it('a late answer after the opening identity changed is ignored', () => {
    const held = run(hydrate([approval('a1', 2)]), opening(frame(2, { marker: v1 })))
    // Reopened on a new journal: a markerless opening snapshot drops the old marker.
    const reopened = run(
      held,
      opening({
        type: 'snapshot',
        sessionId: S,
        page: { ...tailPage(S, [reply('r9', 9)]), epoch: 'epoch-b' },
        fence: 1
      })
    )
    const late = run(reopened, {
      type: 'requests-complete',
      marker: v1,
      items: [approval('a1', 2)]
    })
    expect(late).toBe(reopened)
    expect(shownPromptIds(late)).toEqual([])
  })
})

describe('a failure retrying cannot fix', () => {
  const held = run(hydrate([approval('a1', 2)]), opening(frame(2, { marker: v1 })))

  it("ends history's stand-in for that marker", () => {
    const next = run(held, { type: 'requests-failed', marker: v1 })
    expect(next.currentRequests).toEqual([])
    expect(shownPromptIds(next)).toEqual([])
  })

  it('is ignored for a marker that is no longer current, or once the host has answered', () => {
    const stale = run(held, { type: 'requests-failed', marker: marker(S, 'v0') })
    expect(stale).toBe(held)
    const answered = run(held, {
      type: 'requests-complete',
      marker: v1,
      items: [approval('a1', 2)]
    })
    expect(run(answered, { type: 'requests-failed', marker: v1 })).toBe(answered)
  })

  it('a contract-breaking answer reaches the reducer as that failure', async () => {
    const chat = openChat({ sessionId: S, page: tailPage(S, [approval('a1', 2)]) })
    await settle()
    chat.emit('marker', frame(2, { marker: v1 }))
    await settle()
    chat.reads.at(-1)?.resolve({ marker: v1, json: '{"not":"a list"}', nextCursor: null })
    await settle()
    expect(chat.state().currentRequests).toEqual([])
    expect(shownPromptIds(chat.state())).toEqual([])
    chat.dispose()
  })
})

describe('failures for a marker the reader has moved past', () => {
  it("an old version's failure after a newer same-owner marker changes nothing", () => {
    const held = run(hydrate([approval('a1', 2)]), opening(frame(2, { marker: v1 })))
    const newer = run(held, live(frame(3, { marker: marker(S, 'v2', { revision: 2 }) })))
    expect(newer.requestMarker?.version).toBe('v2')
    expect(run(newer, { type: 'requests-failed', marker: v1 })).toBe(newer)
  })

  it("the current version's final failure clears to [] and later rows do not re-enable", () => {
    const held = run(hydrate([approval('a1', 2)]), opening(frame(2, { marker: v1 })))
    const failed = run(held, { type: 'requests-failed', marker: v1 })
    const later = run(
      failed,
      live(frame(3, { items: [approval('a2', 3)], actionablePromptIds: ['a1', 'a2'] }))
    )
    expect(later.currentRequests).toEqual([])
    expect(shownPromptIds(later)).toEqual([])
  })
})

describe('eligibility on every change while history stands in', () => {
  const held = run(hydrate([approval('a1', 2)]), opening(frame(2, { marker: v1 })))

  it('starts retained for a whole command approval the host listed', () => {
    expect(retained(held)).toBe(true)
    expect(shownPromptIds(held)).toEqual(['a1'])
  })

  it('a question row qualifies the same way', () => {
    const next = run(hydrate([question('q1', 2)]), opening(frame(2, { marker: v1 })))
    expect(retained(next)).toBe(true)
    expect(shownPromptIds(next)).toEqual(['q1'])
  })

  it.each([
    ['a URL approval', [urlApproval('u1', 2)], ['u1']],
    [
      'an approval of a kind this build lacks',
      [
        {
          ...approval('n1', 2),
          body: { ...approval('n1', 2).body, subject: { kind: 'newer' } }
        } as AgentJournalRenderItem
      ],
      ['n1']
    ],
    ['a shortened row', [{ ...approval('s1', 2), shortened: true as const }], ['s1']],
    ['an omitted actionable list', [approval('a1', 2)], undefined]
  ])('%s keeps no history past the marker', (_name, items, actionable) => {
    const base =
      actionable === undefined
        ? run(EMPTY_STRUCTURED_AGENT_SESSION, {
            type: 'history-page',
            page: tailPage(S, items, { actionablePromptIds: undefined })
          })
        : hydrate(items, actionable)
    const next = run(base, opening(frame(2, { marker: v1 })))
    expect(next.currentRequests).toEqual([])
    expect(shownPromptIds(next)).toEqual([])
  })

  it('a URL approval arriving later ends retention', () => {
    const next = run(
      held,
      live(frame(3, { items: [urlApproval('u1', 3)], actionablePromptIds: ['a1', 'u1'] }))
    )
    expect(next.currentRequests).toEqual([])
  })

  it('the same ID at a new, shortened revision ends retention', () => {
    const next = run(
      held,
      live(
        frame(3, {
          items: [{ ...approval('a1', 3), revision: 2, shortened: true }],
          actionablePromptIds: ['a1']
        })
      )
    )
    expect(next.currentRequests).toEqual([])
  })

  it('rows that arrive without the actionable list end retention', () => {
    const next = run(held, live(frame(3, { items: [reply('r3', 3)] })))
    expect(next.actionablePromptIds).toBeUndefined()
    expect(next.currentRequests).toEqual([])
  })

  it('a list that drops the row leaves nothing to stand in for: cleared to []', () => {
    const next = run(held, live(frame(3, { items: [reply('r3', 3)], actionablePromptIds: [] })))
    expect(retained(next)).toBe(false)
    expect(next.currentRequests).toEqual([])
    expect(shownPromptIds(next)).toEqual([])
  })

  it('a first marker with no qualifying row keeps no history', () => {
    const none = run(hydrate([reply('r1', 1)]), opening(frame(1, { marker: v1 })))
    expect(none.currentRequests).toEqual([])
    const unlisted = run(hydrate([approval('a1', 2)], []), opening(frame(2, { marker: v1 })))
    expect(unlisted.currentRequests).toEqual([])
    // A row arriving after that waits for the host's answer.
    const later = run(
      unlisted,
      live(frame(3, { items: [approval('a2', 3)], actionablePromptIds: ['a2'] }))
    )
    expect(shownPromptIds(later)).toEqual([])
  })

  it('a later old page carrying a URL approval ends retention', () => {
    // The host listed the older row as actionable; it arrives only with the older page.
    const listed = run(
      hydrate([approval('a1', 2)], ['a1', 'u0']),
      opening(frame(2, { marker: v1 }))
    )
    const withOlder = { ...listed, hasOlder: true }
    const next = run(withOlder, {
      type: 'older-page',
      requestedCursor: { epoch: 'epoch-a', sequence: 2 },
      page: { ...tailPage(S, [urlApproval('u0', 1)]), direction: 'before' }
    })
    expect(next.currentRequests).toEqual([])
  })

  it('the authoritative answer replaces retention at once, pending or empty', () => {
    expect(
      shownPromptIds(
        run(held, { type: 'requests-complete', marker: v1, items: [approval('a1', 2)] })
      )
    ).toEqual(['a1'])
    expect(shownPromptIds(run(held, { type: 'requests-complete', marker: v1, items: [] }))).toEqual(
      []
    )
  })

  it('before any marker, history shows exactly as it did (pre-marker exposure unchanged)', () => {
    const before = hydrate([urlApproval('u1', 2), { ...approval('s1', 2), shortened: true }], [])
    expect(before.requestMarker).toBeUndefined()
    expect(before.currentRequests).toBeUndefined()
    expect(shownPromptIds(before)).toEqual([])
    const unlisted = run(EMPTY_STRUCTURED_AGENT_SESSION, {
      type: 'history-page',
      page: tailPage(S, [urlApproval('u1', 2)], { actionablePromptIds: undefined })
    })
    expect(shownPromptIds(unlisted)).toEqual(['u1'])
  })
})

describe("another session's marker", () => {
  it('on a later frame is neither observed nor applied', async () => {
    const chat = openChat({ sessionId: S, page: tailPage(S, [approval('a1', 2)]) })
    await settle()
    chat.emit('marker', frame(2, { marker: v1 }))
    await settle()
    chat.emit('foreign-later', frame(3, { marker: marker('session-other', 'x2', { revision: 2 }) }))
    await settle()
    expect(chat.reads).toHaveLength(1)
    expect(chat.state().requestMarker?.version).toBe('v1')
    chat.dispose()
  })

  it('a reader restart naming another session fails that read; the card waits for the host', async () => {
    const chat = openChat({ sessionId: S, page: tailPage(S, [approval('a1', 2)]) })
    await settle()
    chat.emit('marker', frame(2, { marker: v1 }))
    await settle()
    chat.reads.at(-1)?.resolve({
      marker: marker('session-other', 'x2', { revision: 2 }),
      json: '[]',
      nextCursor: null,
      restart: true
    })
    await settle()
    expect(chat.state().requestMarker?.version).toBe('v1')
    expect(chat.state().currentRequests).toEqual([])
    chat.dispose()
  })

  it('on an opening frame is neither observed nor applied', async () => {
    const chat = openChat({ sessionId: S, page: tailPage(S, [approval('a1', 2)]) })
    await settle()
    chat.emit('foreign', frame(2, { marker: marker('session-other', 'x1') }))
    await settle()
    expect(chat.reads).toHaveLength(0)
    expect(chat.state().requestMarker).toBeUndefined()
    expect(shownPromptIds(chat.state())).toEqual(['a1'])
    chat.dispose()
  })
})
