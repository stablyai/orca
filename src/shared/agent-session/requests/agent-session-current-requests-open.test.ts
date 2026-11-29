import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import type { AgentSessionHistoryPage, AgentSessionSubscribeEvent } from '../agent-session-wire'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession,
  type StructuredAgentSessionAction,
  type StructuredAgentSessionState
} from '../view/live-read/structured-agent-session-reducer'
import { startStructuredAgentSessionLiveRead } from '../view/live-read/structured-agent-session-live-read'
import { pendingStructuredSessionPrompts } from '../view/structured-agent-session-message-projection'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from './agent-session-current-requests-capability'
import type {
  AgentSessionCurrentRequestsMarker,
  AgentSessionCurrentRequestsPiece
} from './agent-session-current-requests-wire'
import { applyCurrentRequestsMarker } from './agent-session-current-requests'

const SESSION = 'session-a'
const EPOCH = 'epoch-a'

function approval(itemId: string, sequence: number): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt: sequence,
    body: {
      kind: 'approval',
      title: 'Run a command?',
      detail: null,
      options: [{ id: 'allow', label: 'Allow' }],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    }
  }
}

function reply(itemId: string, sequence: number): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt: sequence,
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: itemId }] }
  }
}

function marker(
  version: string,
  overrides: Partial<AgentSessionCurrentRequestsMarker> = {}
): AgentSessionCurrentRequestsMarker {
  return {
    contract: AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY,
    sessionId: SESSION,
    epoch: EPOCH,
    publisher: 'publisher-a',
    revision: 1,
    owner: 'owner-a',
    version,
    ...overrides
  }
}

function tailPage(items: AgentJournalRenderItem[]): AgentSessionHistoryPage {
  const newest = items.at(-1)?.sequence ?? 0
  return {
    sessionId: SESSION,
    epoch: EPOCH,
    fence: 1,
    actionablePromptIds: items
      .filter((item) => item.body.kind === 'approval' && item.body.resolution.state === 'pending')
      .map((item) => item.itemId),
    direction: 'tail',
    items,
    removedItemIds: [],
    submissions: [],
    window: {
      oldest: items[0] ? { epoch: EPOCH, sequence: items[0].sequence } : null,
      newest: items.at(-1) ? { epoch: EPOCH, sequence: newest } : null,
      nextCursor: { epoch: EPOCH, sequence: items[0]?.sequence ?? 0 }
    },
    liveCursor: { epoch: EPOCH, sequence: newest },
    hasOlder: false,
    hasNewer: false
  }
}

function openingBatch(
  sequence: number,
  currentRequests: AgentSessionCurrentRequestsMarker
): AgentSessionSubscribeEvent {
  return {
    type: 'batch',
    sessionId: SESSION,
    batch: { cursor: { epoch: EPOCH, sequence }, items: [], removedItemIds: [], submissions: [] },
    fence: 1,
    currentRequests
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

function shownPromptIds(state: StructuredAgentSessionState): string[] {
  return pendingStructuredSessionPrompts({
    journalItems: state.items,
    currentRequests: state.currentRequests,
    actionablePromptIds: state.actionablePromptIds
  }).map((item) => item.itemId)
}

/** Opens a chat as its pane does: tail history, then subscribe, then read the host's current requests. */
function openChat(args: {
  history: AgentJournalRenderItem[]
  opening: AgentSessionCurrentRequestsMarker
}) {
  let state = EMPTY_STRUCTURED_AGENT_SESSION
  const shown: string[][] = []
  const apply = (action: StructuredAgentSessionAction): void => {
    const next = reduceStructuredAgentSession(state, action, 0)
    if (next === state) {
      return
    }
    state = next
    shown.push(shownPromptIds(state))
  }
  const read = deferred<AgentSessionCurrentRequestsPiece>()
  const reads: unknown[] = []
  let emit: ((event: AgentSessionSubscribeEvent) => void) | undefined
  const live = startStructuredAgentSessionLiveRead({
    applyRequests: apply,
    applyEvent: (event, options) => apply({ type: 'event', event, ...options }),
    applyError: () => {},
    getCursor: () => state.cursor,
    onContactLost: () => {},
    onHistoryReadInvalidated: () => {},
    hydrate: async () => {
      apply({ type: 'history-page', page: tailPage(args.history) })
    },
    sessionId: SESSION,
    subscribe: async (_params, onEvent) => {
      emit = onEvent
      return { unsubscribe: () => {} }
    },
    readCurrentRequests: (request) => {
      reads.push(request)
      return read.promise
    },
    subscribeRetryNow: () => () => {}
  })
  return {
    shown,
    reads,
    state: () => state,
    emit: (event: AgentSessionSubscribeEvent) => emit?.(event),
    subscribed: () => emit !== undefined,
    answerRequests: (items: AgentJournalRenderItem[]) =>
      read.resolve({ marker: args.opening, json: JSON.stringify(items), nextCursor: null }),
    dispose: live.dispose
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
  }
}

describe('opening a chat whose host owns its current requests', () => {
  it('keeps a pending approval card up from history through the first current-requests answer', async () => {
    const pending = approval('approval-1', 2)
    const opening = marker('v1')
    const chat = openChat({ history: [reply('reply-1', 1), pending], opening })
    await settle()
    expect(chat.subscribed()).toBe(true)
    chat.emit(openingBatch(2, opening))
    await settle()
    expect(chat.reads).toHaveLength(1)
    chat.answerRequests([pending])
    await settle()

    // Each published state draws the card: no gap while the host's answer is in flight.
    expect(chat.shown.length).toBeGreaterThanOrEqual(3)
    expect(chat.shown.every((ids) => ids.length === 1 && ids[0] === 'approval-1')).toBe(true)
    expect(chat.state().requestAuthority).toEqual(opening)
    chat.dispose()
  })

  it("lets the host's answer remove a card history still shows as pending", async () => {
    const stale = approval('approval-stale', 2)
    const opening = marker('v1')
    const chat = openChat({ history: [stale], opening })
    await settle()
    chat.emit(openingBatch(2, opening))
    await settle()
    chat.answerRequests([])
    await settle()
    expect(shownPromptIds(chat.state())).toEqual([])
    expect(chat.state().currentRequests).toEqual([])
    chat.dispose()
  })

  it('never draws a card in a chat with no request at any step', async () => {
    const opening = marker('v1')
    const chat = openChat({ history: [reply('reply-1', 1)], opening })
    await settle()
    chat.emit(openingBatch(1, opening))
    await settle()
    chat.answerRequests([])
    await settle()
    expect(chat.shown.every((ids) => ids.length === 0)).toBe(true)
    chat.dispose()
  })

  it('ignores an answer for a version the host has since replaced', async () => {
    const pending = approval('approval-1', 2)
    const opening = marker('v1')
    const chat = openChat({ history: [pending], opening })
    await settle()
    chat.emit(openingBatch(2, opening))
    await settle()
    // A newer marker arrives before the v1 read lands.
    chat.emit(openingBatch(3, marker('v2', { revision: 2 })))
    await settle()
    chat.answerRequests([])
    await settle()
    expect(chat.state().requestAuthority).toBeUndefined()
    expect(chat.state().requestMarker?.version).toBe('v2')
    chat.dispose()
  })
})

describe('current-request markers', () => {
  const known = [approval('approval-1', 2)]

  it("clears a previous owner's requests when a new owner takes over", () => {
    const prior = marker('v1')
    const next = applyCurrentRequestsMarker(
      { currentRequests: known, requestMarker: prior, requestAuthority: prior },
      marker('v2', { owner: 'owner-b', revision: 2 })
    )
    expect(next.currentRequests).toEqual([])
    expect(next.requestAuthority).toBeUndefined()
  })

  it('keeps the same owner’s requests while its newer answer is read', () => {
    const prior = marker('v1')
    const next = applyCurrentRequestsMarker(
      { currentRequests: known, requestMarker: prior, requestAuthority: prior },
      marker('v2', { revision: 2 })
    )
    expect(next.currentRequests).toBe(known)
    expect(next.requestAuthority).toBe(prior)
  })

  it('keeps an explicit empty list when a reset cleared the requests before any marker', () => {
    const next = applyCurrentRequestsMarker({ currentRequests: [] }, marker('v1'), true)
    expect(next.currentRequests).toEqual([])
    expect(next.requestMarker?.version).toBe('v1')
  })

  it('leaves the requests to history until the first complete answer, on the same journal', () => {
    const next = applyCurrentRequestsMarker({}, marker('v1'), true)
    expect(next.currentRequests).toBeUndefined()
    expect(next.requestAuthority).toBeUndefined()
    expect(next.requestMarker?.version).toBe('v1')
  })

  it('shows no history rows for a first marker on another journal', () => {
    const next = applyCurrentRequestsMarker({}, marker('v1'), false)
    expect(next.currentRequests).toEqual([])
    expect(next.requestMarker?.version).toBe('v1')
  })
})
