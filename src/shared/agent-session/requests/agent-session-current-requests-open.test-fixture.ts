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

export const EPOCH = 'epoch-a'

export function approval(itemId: string, sequence: number): AgentJournalRenderItem {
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

export function reply(itemId: string, sequence: number): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt: sequence,
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: itemId }] }
  }
}

export function marker(
  sessionId: string,
  version: string,
  overrides: Partial<AgentSessionCurrentRequestsMarker> = {}
): AgentSessionCurrentRequestsMarker {
  return {
    contract: AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY,
    sessionId,
    epoch: EPOCH,
    publisher: 'publisher-a',
    revision: 1,
    owner: 'owner-a',
    version,
    ...overrides
  }
}

function pendingIds(items: AgentJournalRenderItem[]): string[] {
  return items
    .filter(
      (item) =>
        (item.body.kind === 'approval' || item.body.kind === 'question') &&
        item.body.resolution.state === 'pending'
    )
    .map((item) => item.itemId)
}

export function tailPage(
  sessionId: string,
  items: AgentJournalRenderItem[],
  extra: Partial<AgentSessionHistoryPage> = {}
): AgentSessionHistoryPage {
  const newest = items.at(-1)?.sequence ?? 0
  return {
    sessionId,
    epoch: EPOCH,
    fence: 1,
    // The host lists what is still actionable; a test passes undefined for an older host.
    actionablePromptIds: pendingIds(items),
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
    hasNewer: false,
    ...extra
  }
}

export function openingBatch(
  sessionId: string,
  sequence: number,
  currentRequests: AgentSessionCurrentRequestsMarker,
  items: AgentJournalRenderItem[] = []
): Extract<AgentSessionSubscribeEvent, { type: 'batch' }> {
  return {
    type: 'batch',
    sessionId,
    batch: { cursor: { epoch: EPOCH, sequence }, items, removedItemIds: [], submissions: [] },
    fence: 1,
    currentRequests
  }
}

export function shownPromptIds(state: StructuredAgentSessionState): string[] {
  return pendingStructuredSessionPrompts({
    journalItems: state.items,
    currentRequests: state.currentRequests,
    actionablePromptIds: state.actionablePromptIds
  }).map((item) => item.itemId)
}

/** One published state, as the prompt card would draw it. */
export type OpenStep = { step: string; cards: string[]; authority: string | null }

/** Opens a chat as its pane does: tail history, subscribe, then read the host's current requests.
 *  Each request read waits until the test answers, fails or abandons it. */
export function openChat(args: {
  sessionId: string
  page?: AgentSessionHistoryPage
  /** A warm reopen: the reader kept this state, so it resumes without reading history. */
  retained?: StructuredAgentSessionState
}) {
  let state = args.retained ?? EMPTY_STRUCTURED_AGENT_SESSION
  const trace: OpenStep[] = []
  let label = 'open'
  const apply = (action: StructuredAgentSessionAction): void => {
    const next = reduceStructuredAgentSession(state, action, 0)
    if (next === state) {
      return
    }
    state = next
    trace.push({
      step: label,
      cards: shownPromptIds(state),
      authority: state.requestAuthority?.version ?? null
    })
  }
  const reads: {
    request: unknown
    resolve: (piece: AgentSessionCurrentRequestsPiece) => void
    reject: (error: unknown) => void
  }[] = []
  let emit: ((event: AgentSessionSubscribeEvent) => void) | undefined
  const errors: unknown[] = []
  const live = startStructuredAgentSessionLiveRead({
    applyRequests: apply,
    applyEvent: (event, options) => apply({ type: 'event', event, ...options }),
    applyError: (message, refusal) => errors.push({ message, refusal }),
    getCursor: () => state.cursor,
    onContactLost: () => {},
    onHistoryReadInvalidated: () => {},
    ...(args.page
      ? {
          hydrate: async () => {
            label = 'history'
            apply({ type: 'history-page', page: args.page! })
          }
        }
      : {}),
    sessionId: args.sessionId,
    subscribe: async (_params, onEvent) => {
      emit = onEvent
      return { unsubscribe: () => {} }
    },
    readCurrentRequests: (request) =>
      new Promise<AgentSessionCurrentRequestsPiece>((resolve, reject) => {
        reads.push({ request, resolve, reject })
      }),
    subscribeRetryNow: () => () => {}
  })
  return {
    trace,
    reads,
    errors,
    state: () => state,
    subscribed: () => emit !== undefined,
    emit: (step: string, event: AgentSessionSubscribeEvent) => {
      label = step
      emit?.(event)
    },
    answer: (
      step: string,
      opening: AgentSessionCurrentRequestsMarker,
      items: AgentJournalRenderItem[],
      index = reads.length - 1
    ) => {
      label = step
      reads[index]?.resolve({ marker: opening, json: JSON.stringify(items), nextCursor: null })
    },
    fail: (step: string, error: unknown, index = reads.length - 1) => {
      label = step
      reads[index]?.reject(error)
    },
    dispose: live.dispose
  }
}

export async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve()
  }
}
