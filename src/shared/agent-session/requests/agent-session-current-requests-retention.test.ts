import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import type { AgentSessionHistoryPage, AgentSessionSubscribeEvent } from '../agent-session-wire'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from './agent-session-current-requests-capability'
import type {
  AgentSessionCurrentRequestsMarker,
  AgentSessionCurrentRequestsPiece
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

const SID = 'sess-worker-1'
const EPOCH = 'epoch-1'
const FENCE = 7

function approvalItem(
  itemId = 'approval-1',
  opts: Partial<AgentJournalRenderItem> & {
    subject?: Extract<AgentJournalRenderItem['body'], { kind: 'approval' }>['subject']
    resolved?: boolean
  } = {}
): AgentJournalRenderItem {
  const { subject, resolved, ...rest } = opts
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
        ? { state: 'resolved', selectedOptionId: 'allow', resolvedBy: 'desktop', resolvedAt: 1100 }
        : { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    },
    ...rest
  }
}

const makeMarker = (
  overrides: Partial<AgentSessionCurrentRequestsMarker> = {}
): AgentSessionCurrentRequestsMarker => ({
  contract: AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY,
  sessionId: SID,
  epoch: EPOCH,
  publisher: 'pub-1',
  revision: 1,
  owner: 'pub-1:view-1',
  version: 'ver-1',
  ...overrides
})

function makePage(
  items: AgentJournalRenderItem[],
  overrides: Partial<AgentSessionHistoryPage> = {}
): AgentSessionHistoryPage {
  const epoch = overrides.epoch ?? EPOCH
  const last = items.at(-1)
  const latest = last ? { epoch, sequence: last.sequence } : null
  return {
    sessionId: SID,
    epoch,
    fence: FENCE,
    direction: 'tail',
    items,
    removedItemIds: [],
    submissions: [],
    hasOlder: false,
    hasNewer: false,
    window: { oldest: latest, newest: latest, nextCursor: latest ?? { epoch, sequence: 0 } },
    actionablePromptIds: items
      .filter((item) => item.body.kind === 'approval' && item.body.resolution.state === 'pending')
      .map((item) => item.itemId),
    ...overrides
  }
}

const openingBatch = (
  marker?: AgentSessionCurrentRequestsMarker,
  fence = FENCE
): Extract<AgentSessionSubscribeEvent, { type: 'batch' }> => ({
  type: 'batch',
  sessionId: SID,
  fence,
  batch: { cursor: { epoch: EPOCH, sequence: 2 }, items: [], removedItemIds: [], submissions: [] },
  ...(marker ? { currentRequests: marker } : {})
})

const shownIds = (s: StructuredAgentSessionState) =>
  pendingStructuredSessionPrompts({
    journalItems: s.items,
    currentRequests: s.currentRequests,
    actionablePromptIds: s.actionablePromptIds
  }).map((item) => item.itemId)

describe('cold-open current-requests retention', () => {
  it('keeps a pending command approval mounted across the first marker until readCurrentRequests settles', async () => {
    const approval = approvalItem()
    const marker = makeMarker()
    let resolvePiece!: (piece: AgentSessionCurrentRequestsPiece) => void
    let emitStream!: (event: AgentSessionSubscribeEvent) => void
    let state = EMPTY_STRUCTURED_AGENT_SESSION
    const history: string[][] = []
    const apply = (action: Parameters<typeof reduceStructuredAgentSession>[1]) => {
      state = reduceStructuredAgentSession(state, action, 1000)
      history.push(shownIds(state))
    }

    const live = startStructuredAgentSessionLiveRead({
      sessionId: SID,
      applyRequests: apply,
      applyEvent: (event, options) => apply({ type: 'event', event, ...options }),
      applyError: (message, refusal) => apply({ type: 'error', message, refusal }),
      getCursor: () => state.cursor,
      onContactLost: () => {},
      onHistoryReadInvalidated: () => {},
      hydrate: async () => apply({ type: 'history-page', page: makePage([approval]) }),
      subscribe: async (_params, onEvent) => {
        emitStream = onEvent
        return { unsubscribe: () => {} }
      },
      readCurrentRequests: () => new Promise((resolve) => (resolvePiece = resolve)),
      subscribeRetryNow: () => () => {}
    })

    await Promise.resolve()
    await Promise.resolve()
    emitStream(openingBatch(marker))
    expect(currentRequestsRetained(state)).toBe(true)
    expect(awaitingCurrentRequestsAuthority(state)).toBe(true)
    expect(shownIds(state)).toEqual(['approval-1'])

    resolvePiece({ marker, json: JSON.stringify([approval]), nextCursor: null })
    await Promise.resolve()
    await Promise.resolve()
    expect(currentRequestsRetained(state)).toBe(false)
    expect(state.requestAuthority).toEqual(marker)
    expect(history.every((ids) => ids.length === 1 && ids[0] === 'approval-1')).toBe(true)
    live.dispose()
  })

  it('does not retain ineligible rows, fence mismatches, or after resolution/read failure, and keeps reset pages on unknown contracts', () => {
    const ineligible = [
      makePage([approvalItem('url-1', { subject: { kind: 'url', url: 'https://example.com' } })]),
      makePage([approvalItem('short-1', { shortened: true })]),
      makePage([approvalItem('no-ids')], { actionablePromptIds: undefined }),
      makePage([approvalItem('empty-ids')], { actionablePromptIds: [] })
    ]
    for (const page of ineligible) {
      let s = reduceStructuredAgentSession(EMPTY_STRUCTURED_AGENT_SESSION, {
        type: 'history-page',
        page
      })
      s = reduceStructuredAgentSession(s, {
        type: 'event',
        opensSubscription: true,
        event: openingBatch(makeMarker())
      })
      expect(s.currentRequests).toEqual([])
    }

    const plan = approvalItem('plan-1', { subject: { kind: 'plan', text: '# Plan' } })
    const hydrated = reduceStructuredAgentSession(EMPTY_STRUCTURED_AGENT_SESSION, {
      type: 'history-page',
      page: makePage([plan])
    })
    expect(
      reduceStructuredAgentSession(hydrated, {
        type: 'event',
        opensSubscription: true,
        event: openingBatch(makeMarker(), FENCE + 1)
      }).currentRequests
    ).toEqual([])

    const retained = reduceStructuredAgentSession(hydrated, {
      type: 'event',
      opensSubscription: true,
      event: openingBatch(makeMarker())
    })
    expect(currentRequestsRetained(retained)).toBe(true)
    expect(
      reduceStructuredAgentSession(retained, { type: 'requests-failed', marker: makeMarker() })
        .currentRequests
    ).toEqual([])

    const resetState = reduceStructuredAgentSession(hydrated, {
      type: 'event',
      opensSubscription: true,
      event: {
        type: 'reset',
        sessionId: SID,
        reset: 'epoch_changed',
        fence: 9,
        page: makePage([], { epoch: 'epoch-2', fence: 9 }),
        currentRequests: makeMarker({
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests unknown future contract string.
          contract: 'future.v99' as AgentSessionCurrentRequestsMarker['contract'],
          epoch: 'epoch-2'
        })
      }
    })
    expect(resetState.epoch).toBe('epoch-2')
    expect(resetState.items).toEqual([])
  })

  it('drops unqualified markers before reducer/reader and passes markerless frames through uncopied', () => {
    const markerless = openingBatch()
    expect(qualifyRequestMarker(markerless, SID)).toBe(markerless)
    expect(
      'currentRequests' in qualifyRequestMarker(openingBatch(makeMarker({ epoch: 'other' })), SID)
    ).toBe(false)
    expect(
      'currentRequests' in
        qualifyRequestMarker(openingBatch(makeMarker({ sessionId: 'other' })), SID)
    ).toBe(false)
    expect(
      'currentRequests' in
        qualifyRequestMarker({ ...openingBatch(makeMarker()), sessionId: 'other' }, SID)
    ).toBe(false)
  })
})
