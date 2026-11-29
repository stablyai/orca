import { agentSessionCurrentContextRows } from '../conversation-context/agent-session-context-clear'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import type { AgentSessionSubscribeEvent } from '../agent-session-wire'
import type { AgentSessionCurrentRequestsMarker } from './agent-session-current-requests-wire'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from './agent-session-current-requests-capability'

export type AgentSessionCurrentRequestsState = {
  currentRequests?: AgentJournalRenderItem[]
  requestMarker?: AgentSessionCurrentRequestsMarker
  /** Qualification survives contact loss alongside the last complete answer. */
  requestAuthority?: AgentSessionCurrentRequestsMarker
}

export function currentRequestsState(
  state: AgentSessionCurrentRequestsState
): AgentSessionCurrentRequestsState {
  return {
    currentRequests: state.currentRequests,
    requestMarker: state.requestMarker,
    requestAuthority: state.requestAuthority
  }
}

/** A marker in the contract this reader speaks; any other is read as no marker at all. */
export function supportedCurrentRequestsMarker(
  marker: AgentSessionCurrentRequestsMarker | undefined
): AgentSessionCurrentRequestsMarker | undefined {
  return marker?.contract === AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY ? marker : undefined
}

/** A marker the host has not answered yet: whatever cards show, the host has not confirmed them. */
export function awaitingCurrentRequestsAuthority(state: AgentSessionCurrentRequestsState): boolean {
  return state.requestMarker !== undefined && state.requestAuthority === undefined
}

/** Qualified by a marker, not yet answered: the history rows still stand in for the host's list. */
export function currentRequestsRetained(state: AgentSessionCurrentRequestsState): boolean {
  return (
    state.requestMarker !== undefined &&
    state.requestAuthority === undefined &&
    state.currentRequests === undefined
  )
}

/** History may stand in only for rows the host listed as actionable and this reader holds whole:
 *  no shortened copy, and no approval whose subject opens a page or is a kind this build lacks. */
export function currentRequestsRetainable(state: {
  items: readonly AgentJournalRenderItem[]
  actionablePromptIds?: readonly string[]
}): boolean {
  const actionable = state.actionablePromptIds
  if (actionable === undefined) {
    return false
  }
  // With nothing to show, history has nothing to stand in for: the host's answer alone decides.
  const shown = selectAgentSessionCurrentRequests({ items: state.items }).filter((item) =>
    actionable.includes(item.itemId)
  )
  return (
    shown.length > 0 &&
    shown.every(
      (item) =>
        item.shortened !== true &&
        (item.body.kind !== 'approval' ||
          item.body.subject === undefined ||
          item.body.subject.kind === 'plan')
    )
  )
}

/** Retention ends, showing none until the host answers, once a held row no longer qualifies. */
export function withCurrentRequestsRetention<
  T extends AgentSessionCurrentRequestsState & {
    items: readonly AgentJournalRenderItem[]
    actionablePromptIds?: readonly string[]
  }
>(state: T): T {
  return currentRequestsRetained(state) && !currentRequestsRetainable(state)
    ? { ...state, currentRequests: [] }
    : state
}

export function applyCurrentRequestsMarker(
  state: AgentSessionCurrentRequestsState,
  marker: AgentSessionCurrentRequestsMarker,
  /** The first marker opens on the journal this reader holds, whose rows the host listed whole. */
  retainHistory = false
): AgentSessionCurrentRequestsState {
  if (!supportedCurrentRequestsMarker(marker)) {
    return currentRequestsState(state)
  }
  const prior = state.requestMarker ?? state.requestAuthority
  if (prior?.publisher === marker.publisher && marker.revision <= prior.revision) {
    return currentRequestsState(state)
  }
  if (!prior && retainHistory && state.currentRequests === undefined) {
    // The first marker on the history it opened from: that history keeps the cards until the
    // first complete answer replaces it, so a pending card is not dropped and redrawn.
    return { requestMarker: marker }
  }
  const sameOwner =
    prior?.publisher === marker.publisher &&
    prior.owner === marker.owner &&
    prior.epoch === marker.epoch &&
    prior.sessionId === marker.sessionId
  return {
    currentRequests: sameOwner ? state.currentRequests : [],
    requestAuthority: sameOwner ? state.requestAuthority : undefined,
    requestMarker: marker
  }
}

/** Openings assert support; an omitted field later only means unchanged. */
export function currentRequestsAfterEvent(
  state: AgentSessionCurrentRequestsState & {
    fence: number | null
    epoch: string | null
    items: readonly AgentJournalRenderItem[]
    actionablePromptIds?: readonly string[]
  },
  event: Exclude<AgentSessionSubscribeEvent, { type: 'end' }>,
  opensSubscription: boolean
): AgentSessionCurrentRequestsState {
  const marker = supportedCurrentRequestsMarker(event.currentRequests)
  const epoch = event.type === 'batch' ? event.batch.cursor.epoch : event.page.epoch
  if (marker) {
    // Only a fence and epoch both stated and equal prove the same journal; an omitted or
    // missing one is an older or ambiguous input, which keeps no history rows.
    const sameJournal =
      state.epoch !== null &&
      state.epoch === epoch &&
      marker.epoch === epoch &&
      state.fence !== null &&
      event.fence !== undefined &&
      event.fence === state.fence
    return applyCurrentRequestsMarker(
      state,
      marker,
      sameJournal && currentRequestsRetainable(state)
    )
  }
  if (opensSubscription) {
    return currentRequestsState({})
  }
  if (
    state.requestMarker &&
    (epoch !== state.epoch || (event.fence !== undefined && event.fence !== state.fence))
  ) {
    return { currentRequests: [], requestMarker: undefined, requestAuthority: undefined }
  }
  return currentRequestsState(state)
}

/** What the current-requests reader reports: a restart's marker, a complete answer, or a failure
 *  retrying cannot fix. */
export type AgentSessionCurrentRequestsAction =
  | { type: 'requests-marker'; marker: AgentSessionCurrentRequestsMarker }
  | {
      type: 'requests-complete'
      marker: AgentSessionCurrentRequestsMarker
      items: AgentJournalRenderItem[]
    }
  | { type: 'requests-failed'; marker: AgentSessionCurrentRequestsMarker }

export function isAgentSessionCurrentRequestsAction(action: {
  type: string
}): action is AgentSessionCurrentRequestsAction {
  return (
    action.type === 'requests-marker' ||
    action.type === 'requests-complete' ||
    action.type === 'requests-failed'
  )
}

/** The reader's own actions; undefined leaves the state as it is. */
export function currentRequestsAfterAction(
  state: AgentSessionCurrentRequestsState & { epoch: string | null },
  action: AgentSessionCurrentRequestsAction
): AgentSessionCurrentRequestsState | undefined {
  const { marker } = action
  if (action.type === 'requests-marker') {
    // A reader's restart names its own marker: only one on the journal epoch held here applies.
    return supportedCurrentRequestsMarker(marker) && marker.epoch === state.epoch
      ? applyCurrentRequestsMarker(state, marker)
      : undefined
  }
  if (marker.version !== state.requestMarker?.version) {
    return undefined
  }
  if (action.type === 'requests-complete') {
    return marker.epoch === state.epoch
      ? { ...currentRequestsState(state), currentRequests: action.items, requestAuthority: marker }
      : undefined
  }
  // A failure retrying cannot fix ends history's stand-in for this marker; nothing else changes.
  return currentRequestsRetained(state)
    ? { ...currentRequestsState(state), currentRequests: [] }
    : undefined
}

export type AgentSessionCurrentRequest = AgentJournalRenderItem & {
  body: Extract<AgentJournalRenderItem['body'], { kind: 'approval' | 'question' }>
}

/** Complete operational records own controls independently of historical pages. */
export function selectAgentSessionCurrentRequests(state: {
  items: readonly AgentJournalRenderItem[]
  currentRequests?: readonly AgentJournalRenderItem[]
}): AgentSessionCurrentRequest[] {
  return (state.currentRequests ?? agentSessionCurrentContextRows(state.items).items).filter(
    (item): item is AgentSessionCurrentRequest =>
      (item.body.kind === 'approval' || item.body.kind === 'question') &&
      item.body.resolution.state === 'pending'
  )
}
