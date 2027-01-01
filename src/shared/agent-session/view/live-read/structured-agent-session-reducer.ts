import { trimStructuredAgentSessionHistory } from './structured-agent-session-history-retention'
import {
  hostClockField,
  automationResultObservation,
  replacePage,
  mergeItems,
  mergeLiveItems,
  liveItemsWithinWindow,
  hasOlderAfterMerge
} from '../structured-agent-session-history-state'
import {
  currentRequestsAfterAction,
  currentRequestsAfterEvent,
  currentRequestsState,
  withCurrentRequestsRetention,
  type AgentSessionCurrentRequestsAction,
  type AgentSessionCurrentRequestsState
} from '../../requests/agent-session-current-requests'
import type { AgentJournalCursor } from '../../journal/agent-session-journal-identity'
import {
  admitsAgentSessionBatch,
  isNoopAgentSessionBatch,
  liveContextUsageAfterBatch,
  liveContextUsageAfterSnapshot
} from './structured-agent-session-batch-admission'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../journal/agent-session-journal-types'
import type {
  AgentSessionSlashCommand,
  AgentSessionHistoryPage,
  AgentSessionLatestTurn,
  AgentSessionPromptSuggestion,
  AgentSessionSubscribeEvent,
  AgentSessionTurnActivity
} from '../../agent-session-wire'
import type {
  AgentSessionQueuedMessage,
  AgentSessionQueuePause
} from '../../requests/agent-session-queued-message-wire'
import type { AgentSessionBackgroundTaskState } from '../../background-tasks/agent-session-background-task-wire'
import type { AgentSessionRefusalReference } from '../../failures/agent-session-wire-refusals'
import { admitAgentSessionBackgroundTaskState } from '../../background-tasks/agent-session-background-task-state-admission'
import {
  LIVE_TRIM_SLACK_OWN_ITEMS,
  MAX_RETAINED_ITEMS,
  MAX_RETAINED_OWN_ITEMS,
  mergeSubmissions,
  ownItemCount,
  trimRetainedItems
} from '../structured-agent-session-item-retention'
import { readAgentJournalTurn } from '../../lifecycle/records/agent-session-turn-record'
import { agentSessionHasOlderTranscript } from '../../conversation-context/agent-session-context-clear'
import type { AgentSessionContextUsage } from '../../conversation-context/agent-session-context-usage'
import { queuePublicationRetainingMail } from './retain-queued-mail-blocks'
import {
  actionablePromptIdsAfterStructuredAgentSessionBatch,
  hostWorkingAfterStructuredAgentSessionBatch,
  latestTurnAfterStructuredAgentSessionBatch,
  withUnloadedPreviousTurn
} from '../structured-agent-session-live-turn'
import {
  foldStructuredAgentSubagentRoster,
  foldStructuredAgentSubagentRosterPage,
  NO_STRUCTURED_AGENT_SUBAGENT_ROSTER,
  type StructuredAgentSubagentRoster
} from '../structured-agent-session-subagent-roster'

/** Sample hostNow/receivedAt to convert host turn starts into client-clock anchors when attaching mid-turn. */
export type StructuredAgentHostClock = {
  hostNow: number
  receivedAt: number
}

export type StructuredAgentSessionState = AgentSessionCurrentRequestsState & {
  epoch: string | null
  cursor: AgentJournalCursor | null
  fence: number | null
  /** A passive result can share a frame with later rows. Only inspect incoming rows on live updates. */
  lastAutomationResultId?: string
  pendingAutomationResult?: { itemId: string; sequence: number; epoch: string }
  items: AgentJournalRenderItem[]
  submissions: AgentJournalSubmission[]
  /** Own-row trim floor grows with paging so live batches cannot undo loaded history. */
  retainedOwnItemLimit: number
  /** All-agent memory ceiling grows with paging too. */
  retainedItemCap: number
  hasOlder: boolean
  status: 'idle' | 'loading' | 'ready' | 'error'
  /** The failed read's own text, for logs; a surface words `readRefusal` instead. */
  error?: string
  /** The refusal the failed read met, when the host sent one; cleared with `error`. */
  readRefusal?: AgentSessionRefusalReference
  backgroundTasks?: AgentSessionBackgroundTaskState | null
  /** Host-held drafts. Absent = no claim yet (older host); `[]`/null = empty. */
  queuedMessages?: AgentSessionQueuedMessage[] | null
  /** The queue's pause, published with the list; null when it sends on its own. */
  queuePause?: AgentSessionQueuePause | null
  /** Published with the list: the card the queue sends next once nothing runs, else null. */
  nextQueuedMessageId?: string | null
  commands?: AgentSessionSlashCommand[] | null
  activity?: AgentSessionTurnActivity | null
  /** Off the journal, so history pages and snapshots keep it; only a batch sets it. */
  promptSuggestion?: AgentSessionPromptSuggestion | null
  /** Ephemeral mid-turn context reading held between turn-row persistence checkpoints. */
  liveContextUsage?: AgentSessionContextUsage | null
  /** Absent until a frame from a host that stamps `hostNow` has been applied. */
  hostClock?: StructuredAgentHostClock
  /** Retain received roster entries by agent ID beyond the item window; absent until a page arrives. */
  subagentRoster?: StructuredAgentSubagentRoster
  askers?: AgentSessionHistoryPage['askers']
  /** Whole-journal turn state; older hosts omit it and require loaded-item fallback. */
  latestTurn?: AgentSessionLatestTurn | null
  /** Host-actionable prompts; older hosts treat every pending item as waiting. */
  actionablePromptIds?: string[]
  /** Host main-agent work state; older hosts derive from items/submissions. */
  working?: boolean
  /** Bump when a live turn revision falls outside the window so whole-journal turn readers refresh. */
  unloadedTurnRevisions?: number
  /** Bumped when loaded transcript rows are replaced or trimmed, never on reconnects or older pages. */
  transcriptGeneration?: number
}

export type StructuredAgentSessionAction =
  | { type: 'loading' }
  | { type: 'trim-history'; ownLimit?: number }
  | AgentSessionCurrentRequestsAction
  | { type: 'error'; message: string; refusal?: AgentSessionRefusalReference }
  /** First subscription frame restates the roster even on cursor resume; an old host omitting it has no running children. */
  | {
      type: 'event'
      event: AgentSessionSubscribeEvent
      opensSubscription?: boolean
    }
  | { type: 'history-page'; page: AgentSessionHistoryPage }
  | {
      type: 'older-page'
      requestedCursor: AgentJournalCursor
      page: AgentSessionHistoryPage
    }

export const EMPTY_STRUCTURED_AGENT_SESSION: StructuredAgentSessionState = {
  epoch: null,
  cursor: null,
  fence: null,
  items: [],
  submissions: [],
  retainedOwnItemLimit: MAX_RETAINED_OWN_ITEMS,
  retainedItemCap: MAX_RETAINED_ITEMS,
  hasOlder: false,
  status: 'idle'
}

/** `receivedAt` is the client clock at apply time; callers pass it so the reducer stays pure. */
export function reduceStructuredAgentSession(
  state: StructuredAgentSessionState,
  action: StructuredAgentSessionAction,
  receivedAt: number = Date.now()
): StructuredAgentSessionState {
  if (action.type === 'trim-history') {
    const trimmed = trimStructuredAgentSessionHistory(state, action.ownLimit)
    return withCurrentRequestsRetention(
      trimmed.items !== state.items
        ? { ...trimmed, transcriptGeneration: (state.transcriptGeneration ?? 0) + 1 }
        : trimmed
    )
  }
  if (
    action.type === 'requests-marker' ||
    action.type === 'requests-complete' ||
    action.type === 'requests-failed'
  ) {
    const requests = currentRequestsAfterAction(state, action)
    return requests ? { ...state, ...requests } : state
  }
  if (action.type === 'loading') {
    // Keep the last transcript visible while a reconnect rehydrates the stream.
    return { ...state, status: 'loading', error: undefined, readRefusal: undefined }
  }
  if (action.type === 'error') {
    return { ...state, status: 'error', error: action.message, readRefusal: action.refusal }
  }
  if (action.type === 'history-page') {
    return withCurrentRequestsRetention({
      ...replacePage(action.page, action.page.fence ?? null, state.backgroundTasks, state.activity),
      transcriptGeneration: (state.transcriptGeneration ?? 0) + 1,
      ...currentRequestsState(state),
      promptSuggestion: state.promptSuggestion,
      liveContextUsage: state.liveContextUsage,
      commands: state.commands,
      // Live subscription state stays authoritative over a possibly stale history answer.
      ...queuePublicationRetainingMail(state.queuedMessages, state, action.page),
      ...hostClockField(action.page.hostNow, receivedAt, state.hostClock)
    })
  }
  if (action.type === 'older-page') {
    const { page, requestedCursor: requested } = action
    if (state.epoch !== requested.epoch || page.epoch !== requested.epoch) {
      return state
    }
    const head = state.items[0]
    // Head trim overtook the requested anchor; merging would leave a hole. Caller must retry from the new head.
    if (head && head.sequence > requested.sequence) {
      return state
    }
    const order =
      page.liveCursor && !admitsAgentSessionBatch(state, page.liveCursor) ? 'stale' : 'current'
    const items = mergeItems(state.items, page.items, page.removedItemIds, order)
    return withCurrentRequestsRetention({
      ...state,
      items,
      retainedOwnItemLimit: Math.max(state.retainedOwnItemLimit, ownItemCount(items)),
      retainedItemCap: Math.max(state.retainedItemCap, items.length),
      subagentRoster: foldStructuredAgentSubagentRosterPage(state.subagentRoster, page),
      submissions: mergeSubmissions(state.submissions, page.submissions, items, order),
      hasOlder: agentSessionHasOlderTranscript(items, page.hasOlder),
      ...hostClockField(page.hostNow, receivedAt, state.hostClock)
    })
  }
  const event = action.event
  if (event.type === 'end') {
    return state
  }
  if (event.type === 'snapshot' || event.type === 'reset') {
    const requests = currentRequestsAfterEvent(state, event, true)
    const liveContextUsage = liveContextUsageAfterSnapshot(state, event, action.opensSubscription)
    return withCurrentRequestsRetention({
      ...replacePage(
        event.page,
        event.fence,
        admitAgentSessionBackgroundTaskState(event.backgroundTasks),
        event.activity
      ),
      transcriptGeneration: (state.transcriptGeneration ?? 0) + 1,
      ...requests,
      status: 'ready',
      commands: event.commands,
      promptSuggestion: state.promptSuggestion,
      ...(liveContextUsage !== undefined ? { liveContextUsage } : {}),
      ...queuePublicationRetainingMail(state.queuedMessages, event, event.page, state),
      ...hostClockField(event.hostNow, receivedAt, state.hostClock)
    })
  }
  if (!admitsAgentSessionBatch(state, event.batch.cursor)) {
    return state
  }
  const opens = action.opensSubscription === true
  const requests = currentRequestsAfterEvent(state, event, opens)
  const backgroundTasks =
    event.backgroundTasks !== undefined
      ? admitAgentSessionBackgroundTaskState(event.backgroundTasks, state.backgroundTasks)
      : opens
        ? undefined
        : state.backgroundTasks
  const activity = event.activity !== undefined ? event.activity : state.activity
  const promptSuggestion =
    event.promptSuggestion !== undefined ? event.promptSuggestion : state.promptSuggestion
  const liveContextUsage = liveContextUsageAfterBatch(event, state.liveContextUsage, opens)
  const liveItems = liveItemsWithinWindow(state, event.batch.items)
  // Fold every roster revision even outside the window; trimmed rows retain their sequence.
  const subagentRoster = foldStructuredAgentSubagentRoster(
    state.subagentRoster ?? NO_STRUCTURED_AGENT_SUBAGENT_ROSTER,
    event.batch.items,
    event.batch.removedItemIds
  )
  const journalUnchanged =
    liveItems.length === 0 &&
    event.batch.removedItemIds.length === 0 &&
    event.batch.submissions.length === 0
  if (
    isNoopAgentSessionBatch({
      state,
      event,
      journalUnchanged,
      subagentRoster,
      backgroundTasks,
      activity,
      promptSuggestion,
      liveContextUsage,
      requests
    })
  ) {
    return state
  }
  const { items: merged, rescan } = journalUnchanged
    ? { items: state.items, rescan: false }
    : mergeLiveItems(state.items, liveItems, event.batch.removedItemIds)
  const items = !rescan
    ? merged
    : trimRetainedItems(
        merged,
        state.retainedOwnItemLimit,
        state.retainedItemCap,
        LIVE_TRIM_SLACK_OWN_ITEMS
      )
  const outsideWindow = [
    ...(liveItems.length < event.batch.items.length
      ? event.batch.items.filter((item) => !liveItems.includes(item))
      : []),
    ...merged.slice(0, merged.length - items.length)
  ]
  const lostTurnRow = outsideWindow.some((item) => readAgentJournalTurn(item.body) !== null)
  return withCurrentRequestsRetention({
    ...state,
    ...requests,
    cursor: event.batch.cursor,
    ...automationResultObservation(liveItems, event.batch.cursor, state.pendingAutomationResult),
    fence: event.fence ?? state.fence,
    items,
    subagentRoster,
    hasOlder: hasOlderAfterMerge(items, liveItems, items.length < merged.length, state.hasOlder),
    submissions:
      event.batch.submissions.length === 0 && event.batch.removedItemIds.length === 0
        ? state.submissions
        : mergeSubmissions(state.submissions, event.batch.submissions, items),
    status: 'ready',
    error: undefined,
    readRefusal: undefined,
    commands: event.commands !== undefined ? event.commands : state.commands,
    latestTurn: withUnloadedPreviousTurn(
      state.latestTurn,
      latestTurnAfterStructuredAgentSessionBatch(state.latestTurn, event),
      event.batch.items,
      items
    ),
    actionablePromptIds: actionablePromptIdsAfterStructuredAgentSessionBatch(
      state.actionablePromptIds,
      event
    ),
    working: hostWorkingAfterStructuredAgentSessionBatch(state.working, event),
    ...queuePublicationRetainingMail(state.queuedMessages, event, state),
    backgroundTasks,
    ...(activity !== undefined ? { activity } : {}),
    ...(promptSuggestion !== undefined ? { promptSuggestion } : {}),
    ...(liveContextUsage !== undefined ? { liveContextUsage } : {}),
    ...(lostTurnRow ? { unloadedTurnRevisions: (state.unloadedTurnRevisions ?? 0) + 1 } : {}),
    ...hostClockField(event.hostNow, receivedAt, state.hostClock)
  })
}

export function oldestStructuredAgentSessionCursor(
  state: StructuredAgentSessionState
): AgentJournalCursor | null {
  const oldest = state.items[0]
  return state.epoch && oldest ? { epoch: state.epoch, sequence: oldest.sequence } : null
}
