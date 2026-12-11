import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import type { AgentSessionHistoryPage, AgentSessionSubscribeEvent } from '../agent-session-wire'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from './agent-session-current-requests-capability'
import type {
  AgentSessionCurrentRequestsMarker,
  AgentSessionCurrentRequestsPiece,
  AgentSessionCurrentRequestsRead
} from './agent-session-current-requests-wire'
import { qualifyRequestMarker } from './agent-session-current-requests-reader'
import {
  awaitingCurrentRequestsAuthority,
  currentRequestsRetained
} from './agent-session-current-requests'
import { startStructuredAgentSessionLiveRead } from '../view/live-read/structured-agent-session-live-read'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession,
  type StructuredAgentSessionState
} from '../view/live-read/structured-agent-session-reducer'
import { pendingStructuredSessionPrompts } from '../view/structured-agent-session-message-projection'

const SESSION_ID = 'sess-worker-1'
const EPOCH = 'epoch-1'
const FENCE = 7

function approvalItem(
  itemId = 'approval-1',
  overrides: Partial<AgentJournalRenderItem> & {
    subject?: Extract<AgentJournalRenderItem['body'], { kind: 'approval' }>['subject']
    resolved?: boolean
  } = {}
): AgentJournalRenderItem {
  const { subject, resolved, ...rest } = overrides
  return {
    itemId,
    sequence: 2,
    revision: 1,
    observedAt: 1000,
    body: {
      kind: 'approval',
      title: 'Run shell command',
      description: 'git status',
      detail: 'git status',
      options: [
        { id: 'allow', label: 'Allow' },
        { id: 'deny', label: 'Deny' }
      ],
      ...(subject ? { subject } : {}),
      resolution: resolved
        ? {
            state: 'resolved',
            selectedOptionId: 'allow',
            resolvedBy: 'desktop',
            resolvedAt: 1100
          }
        : { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    },
    ...rest
  }
}

function makeMarker(
  overrides: Partial<AgentSessionCurrentRequestsMarker> = {}
): AgentSessionCurrentRequestsMarker {
  return {
    contract: AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY,
    sessionId: SESSION_ID,
    epoch: EPOCH,
    publisher: 'pub-1',
    revision: 1,
    owner: 'pub-1:view-1',
    version: 'ver-1',
    ...overrides
  }
}

function makePage(
  items: AgentJournalRenderItem[],
  overrides: Partial<AgentSessionHistoryPage> = {}
): AgentSessionHistoryPage {
  const epoch = overrides.epoch ?? EPOCH
  const last = items.at(-1)
  const latest = last ? { epoch, sequence: last.sequence } : null
  const nextCursor = latest ?? { epoch, sequence: 0 }
  return {
    sessionId: SESSION_ID,
    epoch,
    fence: FENCE,
    direction: 'tail',
    items,
    removedItemIds: [],
    submissions: [],
    hasOlder: false,
    hasNewer: false,
    window: { oldest: latest, newest: latest, nextCursor },
    actionablePromptIds: items
      .filter((item) => item.body.kind === 'approval' && item.body.resolution.state === 'pending')
      .map((item) => item.itemId),
    ...overrides
  }
}

function shownIds(state: StructuredAgentSessionState): string[] {
  return pendingStructuredSessionPrompts({
    journalItems: state.items,
    currentRequests: state.currentRequests,
    actionablePromptIds: state.actionablePromptIds
  }).map((item) => item.itemId)
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('cold-open current-requests retention', () => {
  it('keeps a pending command approval mounted across the first marker until readCurrentRequests settles', async () => {
    const approval = approvalItem()
    const marker = makeMarker()
    const pieceDeferred = deferred<AgentSessionCurrentRequestsPiece>()
    const seenReads: AgentSessionCurrentRequestsRead[] = []
    let emitStream!: (event: AgentSessionSubscribeEvent) => void
    let state = EMPTY_STRUCTURED_AGENT_SESSION
    const promptHistory: string[][] = []

    const apply = (action: Parameters<typeof reduceStructuredAgentSession>[1]) => {
      state = reduceStructuredAgentSession(state, action, 1000)
      promptHistory.push(shownIds(state))
    }

    const live = startStructuredAgentSessionLiveRead({
      sessionId: SESSION_ID,
      applyRequests: apply,
      applyEvent: (event, options) => apply({ type: 'event', event, ...options }),
      applyError: (message, refusal) => apply({ type: 'error', message, refusal }),
      getCursor: () => state.cursor,
      onContactLost: () => {},
      onHistoryReadInvalidated: () => {},
      hydrate: async () => {
        apply({ type: 'history-page', page: makePage([approval]) })
      },
      subscribe: async (_params, onEvent) => {
        emitStream = onEvent
        return { unsubscribe: () => {} }
      },
      readCurrentRequests: (req) => {
        seenReads.push(req)
        return pieceDeferred.promise
      },
      subscribeRetryNow: () => () => {}
    })

    await Promise.resolve()
    await Promise.resolve()
    expect(shownIds(state)).toEqual(['approval-1'])

    emitStream({
      type: 'batch',
      sessionId: SESSION_ID,
      fence: FENCE,
      batch: {
        cursor: { epoch: EPOCH, sequence: 2 },
        items: [],
        removedItemIds: [],
        submissions: []
      },
      currentRequests: marker
    })

    // First marker on the same journal retains history rows — never drops to [].
    expect(currentRequestsRetained(state)).toBe(true)
    expect(awaitingCurrentRequestsAuthority(state)).toBe(true)
    expect(shownIds(state)).toEqual(['approval-1'])
    expect(seenReads).toEqual([{ sessionId: SESSION_ID, version: marker.version, cursor: 0 }])

    pieceDeferred.resolve({
      marker,
      json: JSON.stringify([approval]),
      nextCursor: null
    })
    await Promise.resolve()
    await Promise.resolve()

    expect(currentRequestsRetained(state)).toBe(false)
    expect(awaitingCurrentRequestsAuthority(state)).toBe(false)
    expect(state.requestAuthority).toEqual(marker)
    expect(shownIds(state)).toEqual(['approval-1'])
    expect(promptHistory.every((ids) => ids.length === 1 && ids[0] === 'approval-1')).toBe(true)

    live.dispose()
  })

  it('drops ineligible rows (URL, unknown subject, shortened, missing actionablePromptIds) until the host answers', () => {
    const cases: { name: string; page: AgentSessionHistoryPage }[] = [
      {
        name: 'URL approval',
        page: makePage([
          approvalItem('url-1', { subject: { kind: 'url', url: 'https://example.com' } })
        ])
      },
      {
        name: 'unknown subject approval',
        page: makePage([
          approvalItem('future-1', {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests forward-compat unknown subject kind from a newer host.
            subject: { kind: 'future-kind' } as unknown as Extract<
              AgentJournalRenderItem['body'],
              { kind: 'approval' }
            >['subject']
          })
        ])
      },
      {
        name: 'shortened approval row',
        page: makePage([approvalItem('short-1', { shortened: true })])
      },
      {
        name: 'missing actionablePromptIds',
        page: makePage([approvalItem('no-ids')], { actionablePromptIds: undefined })
      },
      {
        name: 'empty actionablePromptIds',
        page: makePage([approvalItem('empty-ids')], { actionablePromptIds: [] })
      }
    ]

    for (const { name, page } of cases) {
      let state = reduceStructuredAgentSession(EMPTY_STRUCTURED_AGENT_SESSION, {
        type: 'history-page',
        page
      })
      state = reduceStructuredAgentSession(state, {
        type: 'event',
        opensSubscription: true,
        event: {
          type: 'batch',
          sessionId: SESSION_ID,
          fence: FENCE,
          batch: {
            cursor: { epoch: EPOCH, sequence: 2 },
            items: [],
            removedItemIds: [],
            submissions: []
          },
          currentRequests: makeMarker()
        }
      })
      expect(state.currentRequests, name).toEqual([])
      expect(shownIds(state), name).toEqual([])
    }
  })

  it('retains plan approvals and ends retention if a stream frame resolves or disqualifies the row or if the read fails permanently', async () => {
    const plan = approvalItem('plan-1', {
      subject: { kind: 'plan', text: '# Plan' }
    })
    let state = reduceStructuredAgentSession(EMPTY_STRUCTURED_AGENT_SESSION, {
      type: 'history-page',
      page: makePage([plan])
    })
    const marker = makeMarker()
    state = reduceStructuredAgentSession(state, {
      type: 'event',
      opensSubscription: true,
      event: {
        type: 'batch',
        sessionId: SESSION_ID,
        fence: FENCE,
        batch: {
          cursor: { epoch: EPOCH, sequence: 2 },
          items: [],
          removedItemIds: [],
          submissions: []
        },
        currentRequests: marker
      }
    })
    expect(currentRequestsRetained(state)).toBe(true)
    expect(shownIds(state)).toEqual(['plan-1'])

    // Resolving the row on the stream ends retention immediately.
    const resolvedState = reduceStructuredAgentSession(state, {
      type: 'event',
      event: {
        type: 'batch',
        sessionId: SESSION_ID,
        fence: FENCE,
        batch: {
          cursor: { epoch: EPOCH, sequence: 3 },
          items: [approvalItem('plan-1', { sequence: 3, revision: 2, resolved: true })],
          removedItemIds: [],
          submissions: []
        },
        actionablePromptIds: []
      }
    })
    expect(resolvedState.currentRequests).toEqual([])
    expect(shownIds(resolvedState)).toEqual([])

    // Permanent read failure also ends retention.
    const failedState = reduceStructuredAgentSession(state, {
      type: 'requests-failed',
      marker
    })
    expect(failedState.currentRequests).toEqual([])
    expect(shownIds(failedState)).toEqual([])
  })

  it('requires matching epoch and fence to retain and preserves snapshot/reset pages on unknown contract markers', () => {
    const approval = approvalItem()
    const hydrated = reduceStructuredAgentSession(EMPTY_STRUCTURED_AGENT_SESSION, {
      type: 'history-page',
      page: makePage([approval])
    })

    // Fence changed -> never retains.
    const movedFence = reduceStructuredAgentSession(hydrated, {
      type: 'event',
      opensSubscription: true,
      event: {
        type: 'batch',
        sessionId: SESSION_ID,
        fence: FENCE + 1,
        batch: {
          cursor: { epoch: EPOCH, sequence: 2 },
          items: [],
          removedItemIds: [],
          submissions: []
        },
        currentRequests: makeMarker()
      }
    })
    expect(movedFence.currentRequests).toEqual([])

    // Unknown contract on reset must not overwrite the fresh page with old state.
    const resetPage = makePage([], { epoch: 'epoch-2', fence: 9 })
    const resetState = reduceStructuredAgentSession(hydrated, {
      type: 'event',
      opensSubscription: true,
      event: {
        type: 'reset',
        sessionId: SESSION_ID,
        reset: 'epoch_changed',
        fence: 9,
        page: resetPage,
        currentRequests: makeMarker({
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests unknown future contract string.
          contract: 'future.contract.v99' as AgentSessionCurrentRequestsMarker['contract'],
          epoch: 'epoch-2'
        })
      }
    })
    expect(resetState.epoch).toBe('epoch-2')
    expect(resetState.fence).toBe(9)
    expect(resetState.items).toEqual([])
  })

  it('drops unqualified markers in the live read and passes markerless frames through uncopied', async () => {
    const markerless: AgentSessionSubscribeEvent = {
      type: 'batch',
      sessionId: SESSION_ID,
      fence: FENCE,
      batch: {
        cursor: { epoch: EPOCH, sequence: 2 },
        items: [],
        removedItemIds: [],
        submissions: []
      }
    }
    expect(qualifyRequestMarker(markerless, SESSION_ID)).toBe(markerless)

    const wrongEpoch = qualifyRequestMarker(
      { ...markerless, currentRequests: makeMarker({ epoch: 'other-epoch' }) },
      SESSION_ID
    )
    expect('currentRequests' in wrongEpoch && wrongEpoch.currentRequests).toBeUndefined()

    const wrongSession = qualifyRequestMarker(
      { ...markerless, currentRequests: makeMarker({ sessionId: 'other-session' }) },
      SESSION_ID
    )
    expect('currentRequests' in wrongSession && wrongSession.currentRequests).toBeUndefined()

    const wrongFrameSession = qualifyRequestMarker(
      { ...markerless, sessionId: 'other-session', currentRequests: makeMarker() },
      SESSION_ID
    )
    expect(
      'currentRequests' in wrongFrameSession && wrongFrameSession.currentRequests
    ).toBeUndefined()

    // Late requests-complete or restart marker from another epoch is ignored by the reducer.
    const hydrated = reduceStructuredAgentSession(EMPTY_STRUCTURED_AGENT_SESSION, {
      type: 'history-page',
      page: makePage([approvalItem()])
    })
    const retained = reduceStructuredAgentSession(hydrated, {
      type: 'event',
      opensSubscription: true,
      event: { ...markerless, currentRequests: makeMarker() }
    })
    const staleRestart = reduceStructuredAgentSession(retained, {
      type: 'requests-marker',
      marker: makeMarker({ epoch: 'other-epoch', revision: 2, version: 'ver-2' })
    })
    expect(staleRestart).toBe(retained)
  })
})
