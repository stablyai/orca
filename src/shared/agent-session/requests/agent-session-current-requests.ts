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

/** A marker in the contract this reader speaks; any other is treated as absent. */
export function supportedCurrentRequestsMarker(
  marker: AgentSessionCurrentRequestsMarker | undefined
): AgentSessionCurrentRequestsMarker | undefined {
  return marker?.contract === AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY ? marker : undefined
}

/** A marker whose host answer has not arrived yet. */
export function awaitingCurrentRequestsAuthority(state: AgentSessionCurrentRequestsState): boolean {
  return state.requestMarker !== undefined && state.requestAuthority === undefined
}

/** History rows are standing in for the host's list while its first marker loads. */
export function currentRequestsRetained(state: AgentSessionCurrentRequestsState): boolean {
  return (
    state.requestMarker !== undefined &&
    state.requestAuthority === undefined &&
    state.currentRequests === undefined
  )
}

/** History may stand in only for whole, host-actionable rows (never shortened, URL, or unknown-subject approvals). */
export function currentRequestsRetainable(state: {
  items: readonly AgentJournalRenderItem[]
  actionablePromptIds?: readonly string[]
}): boolean {
  const actionable = state.actionablePromptIds
  if (!actionable || actionable.length === 0) {
    return false
  }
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

/** End history retention immediately if a subsequent state change disqualifies held rows. */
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
    return { currentRequests: undefined, requestAuthority: undefined, requestMarker: marker }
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
  const epoch = event.type === 'batch' ? event.batch.cursor.epoch : event.page.epoch
  const rawMarker = supportedCurrentRequestsMarker(event.currentRequests)
  const marker =
    rawMarker && rawMarker.sessionId === event.sessionId && rawMarker.epoch === epoch
      ? rawMarker
      : undefined
  if (marker) {
    const sameJournal =
      state.epoch !== null &&
      state.epoch === epoch &&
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

export function currentRequestsAfterAction(
  state: AgentSessionCurrentRequestsState & { epoch: string | null },
  action: AgentSessionCurrentRequestsAction
): AgentSessionCurrentRequestsState | undefined {
  const { marker } = action
  if (action.type === 'requests-marker') {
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
