import { newestNativeChatUserTurnKey } from './native-chat-live-turn-membership'
// Share desktop/mobile keys anchored on the opening user entry or provider-resumed turn record.
// Explicit conversation/missing-turn scopes own no turn; legacy hosts fall back to journal order, then position.

import { agentJournalSubmissionKey } from '../../../agent-session/journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../../agent-session/journal/agent-session-journal-producer'
import { isQueuedAgentJournalSubmission } from '../../../agent-session/requests/agent-session-queued-submission'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission,
  AgentJournalTurnLifecycle
} from '../../../agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../agent-session/lifecycle/records/agent-session-turn-record'
import {
  nativeChatJournalOrderTurnKeys,
  nativeChatPositionalTurnKeys,
  nativeChatRowTurnKeys,
  nativeChatTurnDrawOrder,
  nativeChatUserRowOpensTurn,
  type NativeChatOpensTurn,
  type NativeChatTurnMember
} from './native-chat-turn-grouping'
import { dispatchWasWithdrawn } from '../../../agent-session/requests/structured-agent-session-dispatch-rejection'
import { inSendOrder } from '../pending-sends/native-chat-send-order'
import { runningStructuredAgentSessionTurnScope } from '../../../agent-session/view/structured-agent-session-live-turn'
import { nativeChatOpeningTurnKey } from './native-chat-messages-waiting-behind-live-turn'
import type { AgentSessionLatestTurn } from '../../../agent-session/agent-session-wire'
import { nativeChatTurnRowAttribution } from './native-chat-turn-row-attribution'

/** Turn scopes identify hosts that also run /compact through the send path; older hosts omit them. */
export function hostStatesTurnScopes(items: readonly AgentJournalRenderItem[]): boolean {
  return items.some((item) => item.turnScope !== undefined)
}

export type NativeChatTurnJournal = {
  items: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalSubmission[]
  /** Host’s latest turn anchors live rows when its record is unloaded; older hosts omit it. */
  latestTurn?: AgentSessionLatestTurn | null
  /** The host's answer to whether the session's own agent is working; absent from older hosts. */
  working?: boolean
  /** Pages above the loaded rows remain, so the first turn may be cut. */
  hasOlder?: boolean
}

/** Map root records to present user openers via direct/provider-adopted ids; older unnamed records use the nearest preceding user row.
 * Before Codex echoes an opener, use its in-flight submission or host-attributed take-back; otherwise anchor on the record.
 * A steer may echo the shared provider key first, but the earliest in-flight send opened the turn. */
export function structuredAgentTurnAnchors(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[] = [],
  /** Anchored too when its record is above the loaded rows; nothing loaded precedes it. */
  latestTurn?: AgentSessionLatestTurn | null
): ReadonlyMap<string, string> {
  const userItemIds = new Set<string>()
  items.forEach((item) => {
    if (
      item.body.kind === 'message' &&
      item.body.role === 'user' &&
      item.turnScope?.kind !== 'unknown'
    ) {
      userItemIds.add(item.itemId)
    }
  })
  const steeredInto = new Map<string, string>()
  items.forEach((item) => {
    if (item.turnScope?.kind === 'turn' && userItemIds.has(item.itemId)) {
      steeredInto.set(item.itemId, item.turnScope.turnItemId)
    }
  })
  const aliases = new Map<string, string>()
  // Codex steers reuse the running turn’s provider key; the earliest submission naming it is the opener.
  for (const submission of submissions) {
    if (submission.providerItemId && !aliases.has(submission.providerItemId)) {
      aliases.set(submission.providerItemId, agentJournalSubmissionKey(submission.clientMessageId))
    }
  }
  // Handed over and not echoed yet; a send still queued opens nothing ahead of a turn record.
  const inFlight = new Set(
    submissions
      .filter(
        (submission) =>
          submission.dispatchState === 'pending' &&
          !submission.providerItemId &&
          !isQueuedAgentJournalSubmission(submission)
      )
      .map((submission) => agentJournalSubmissionKey(submission.clientMessageId))
  )
  // Stop may take back an opener before its provider echo; host answeredInTurn names the turn or explicit none. Older records fall back to journal order.
  const takenBack = submissions.filter(
    (submission) =>
      !submission.providerItemId &&
      submission.queuedMessageId === undefined &&
      submission.resolvedAt !== null &&
      dispatchWasWithdrawn(submission)
  )
  const itemsById =
    takenBack.length > 0 ? new Map(items.map((item) => [item.itemId, item])) : undefined
  const openedBy = stoppedTurnOpeners(takenBack)
  const unstated = inSendOrder(
    takenBack
      .filter((submission) => submission.answeredInTurn === undefined)
      .flatMap((submission) => {
        const sent = itemsById?.get(agentJournalSubmissionKey(submission.clientMessageId))
        return sent ? [{ sent, submission }] : []
      }),
    ({ submission }) => submission
  )
  const claimed = new Set<string>()
  const anchors = new Map<string, string>()
  let precedingUserItemId: string | null = null
  let inFlightSinceLastTurn: string | null = null
  for (const item of items) {
    if (item.turnScope?.kind === 'unknown') {
      precedingUserItemId = null
      continue
    }
    if (userItemIds.has(item.itemId)) {
      precedingUserItemId = item.itemId
      if (inFlightSinceLastTurn === null && inFlight.has(item.itemId)) {
        inFlightSinceLastTurn = item.itemId
      }
      continue
    }
    const turn = readAgentJournalTurn(item.body)
    if (!turn || !isRootAgentJournalItem(item)) {
      continue
    }
    let anchor = anchorOf(
      item.itemId,
      turn,
      userItemIds,
      aliases,
      steeredInto,
      precedingUserItemId,
      inFlightSinceLastTurn
    )
    const key = turn.userItemId
    const unresolved =
      key !== undefined && !userItemIds.has(key) && !userItemIds.has(aliases.get(key) ?? '')
    // A record naming itself is a turn the provider resumed on its own: no send opened it.
    if (unresolved && key !== item.itemId) {
      const named = openedBy.get(item.itemId)
      if (named !== undefined && itemsById?.has(named)) {
        anchor = named
      } else if (anchor === item.itemId) {
        const opener = unstated.find(
          ({ sent, submission }) =>
            !claimed.has(sent.itemId) && sentBeforeAndTakenBackAfter(item, turn, submission, sent)
        )
        if (opener) {
          claimed.add(opener.sent.itemId)
          anchor = opener.sent.itemId
        }
      }
    }
    anchors.set(item.itemId, anchor)
    inFlightSinceLastTurn = null
  }
  // A long turn's tail can load without its record; anchor it running or settled.
  for (const unloaded of [latestTurn, latestTurn?.unloadedPrevious]) {
    if (unloaded && !anchors.has(unloaded.itemId)) {
      anchors.set(
        unloaded.itemId,
        anchorOf(unloaded.itemId, unloaded.turn, userItemIds, aliases, steeredInto, null, null)
      )
    }
  }
  return anchors
}

/** Only taken-back sends with answeredInTurn.via:start open turns; steers and unknown newer modes do not. */
export function stoppedTurnOpeners(
  takenBack: readonly AgentJournalSubmission[]
): ReadonlyMap<string, string> {
  const openers = new Map<string, string>()
  for (const { answeredInTurn, clientMessageId } of takenBack) {
    if (answeredInTurn?.via === 'start' && !openers.has(answeredInTurn.turnItemId)) {
      openers.set(answeredInTurn.turnItemId, agentJournalSubmissionKey(clientMessageId))
    }
  }
  return openers
}

/** For old chats lacking turn attribution, preserve sent-sequence journal placement across take-back.
 * Temporary until a host floor: when neither field exists, use row position/times despite resume’s whole-second timestamp rewriting. */
function sentBeforeAndTakenBackAfter(
  record: AgentJournalRenderItem,
  turn: AgentJournalTurnLifecycle,
  submission: AgentJournalSubmission,
  sent: AgentJournalRenderItem
): boolean {
  if (submission.submittedSequence !== undefined) {
    return submission.submittedSequence < record.sequence && record.sequence < sent.sequence
  }
  if (turn.startedAt === undefined || submission.resolvedAt === null) {
    return false
  }
  const sentBefore = sent.sequence < record.sequence || submission.submittedAt <= turn.startedAt
  return sentBefore && turn.startedAt <= submission.resolvedAt
}

function anchorOf(
  turnItemId: string,
  turn: AgentJournalTurnLifecycle,
  userItemIds: ReadonlySet<string>,
  aliases: ReadonlyMap<string, string>,
  steeredInto: ReadonlyMap<string, string>,
  precedingUserItemId: string | null,
  inFlightUserItemId: string | null
): string {
  const key = turn.userItemId
  if (key === undefined) {
    return precedingUserItemId ?? turnItemId
  }
  if (userItemIds.has(key)) {
    return key
  }
  const aliased = aliases.get(key)
  if (aliased === undefined || !userItemIds.has(aliased)) {
    return inFlightUserItemId ?? turnItemId
  }
  return inFlightUserItemId !== null && steeredInto.get(aliased) === turnItemId
    ? inFlightUserItemId
    : aliased
}

export type NativeChatTurnMembership = {
  /** Each row's turn by index: the anchor of the turn it belongs to, or undefined for none. */
  turnKeys: (string | undefined)[]
  /** Running root turn’s anchor, otherwise newest user turn awaiting opening; provider-resumed turns need no user row. */
  liveTurnKey: string | undefined
  drawOrder: readonly number[] | null
  /** Key whose record is unloaded; its loaded tail must not be totaled as a complete turn. */
  partialTurnKey?: string
  /** `partialTurnKey` when a later turn followed it: it ended, but nothing loaded says how or when. */
  cutTurnKey?: string
  /** Rows whose source cannot identify a turn, including when live work has no anchor yet. */
  unresolvedRowIds?: ReadonlySet<string>
}

/** Anchoring/unscoped user entries key themselves; steers take their owning turn. Legacy hosts use journal-order keys.
 * opensTurn narrows anchors in interleaved streams; unsent messages belong to no turn and never become live. */
export function nativeChatTurnMembership(
  messages: readonly NativeChatTurnMember[],
  journal?: NativeChatTurnJournal | null,
  opensTurn: NativeChatOpensTurn = nativeChatUserRowOpensTurn
): NativeChatTurnMembership {
  const opens: NativeChatOpensTurn = (message) => message.unsent !== true && opensTurn(message)
  if (!journal) {
    const turnKeys = nativeChatPositionalTurnKeys(messages, opens)
    return {
      turnKeys,
      liveTurnKey: turnKeys.findLast((turnKey) => turnKey !== undefined),
      drawOrder: null
    }
  }
  const loadedAnchors = structuredAgentTurnAnchors(
    journal.items,
    journal.submissions,
    journal.latestTurn
  )
  const cutTurnKey = journal.hasOlder ? cutTurnItemId(journal.items, loadedAnchors) : undefined
  const anchors =
    cutTurnKey === undefined ? loadedAnchors : new Map(loadedAnchors).set(cutTurnKey, cutTurnKey)
  const running = runningStructuredAgentSessionTurnScope(journal)
  if (!hostStatesTurnScopes(journal.items)) {
    const recordKeys = namedRecordKeys(journal.items, anchors)
    const journalKeys = nativeChatJournalOrderTurnKeys(journal.items, recordKeys)
    const rowKeys = nativeChatTurnRowAttribution(messages, journal.items, journalKeys)
    const turnKeys = nativeChatRowTurnKeys(messages, rowKeys, opens)
    const runningNamed = running.kind === 'turn' ? recordKeys.get(running.turnItemId) : null
    return {
      turnKeys,
      liveTurnKey:
        runningNamed ??
        nativeChatOpeningTurnKey(messages, turnKeys, journal) ??
        newestNativeChatUserTurnKey(messages, turnKeys),
      drawOrder: nativeChatTurnDrawOrder(messages, turnKeys, anchoringUserItems(recordKeys))
    }
  }
  const runningKey = running.kind === 'turn' ? anchors.get(running.turnItemId) : undefined
  const anchoring = new Set(anchors.values())
  const byItem = new Map<string, AgentJournalRenderItem['turnScope']>()
  journal.items.forEach((item) => {
    byItem.set(item.itemId, item.turnScope)
  })
  const scopes = nativeChatTurnRowAttribution(messages, journal.items, byItem)
  // `unloadedPrevious` can outlive its turn's rows; beside a cut turn it counts only while it has some.
  const unloadedTurn = [journal.latestTurn, journal.latestTurn?.unloadedPrevious].find(
    (turn) =>
      turn &&
      !scopes.has(turn.itemId) &&
      (cutTurnKey === undefined ||
        journal.items.some(
          ({ turnScope }) => turnScope?.kind === 'turn' && turnScope.turnItemId === turn.itemId
        ))
  )
  const partialTurnKey = unloadedTurn ? anchors.get(unloadedTurn.itemId) : cutTurnKey
  const unresolvedRowIds = new Set<string>()
  const turnKeys = messages.map((message) => {
    const scope = scopes.get(message.id)
    if (scope?.kind === 'unknown') {
      unresolvedRowIds.add(message.id)
      return undefined
    }
    if (message.unsent === true) {
      return undefined
    }
    const turnKey =
      scope?.kind === 'turn' && scope.turnItemId ? anchors.get(scope.turnItemId) : undefined
    if (!opensTurn(message)) {
      return turnKey
    }
    return anchoring.has(message.id) ? message.id : (turnKey ?? message.id)
  })
  const newestUserKey = newestNativeChatUserTurnKey(messages, turnKeys)
  return {
    turnKeys,
    unresolvedRowIds,
    liveTurnKey:
      runningKey ??
      nativeChatOpeningTurnKey(messages, turnKeys, journal) ??
      // A steer can be the newest message, but its cut turn has ended.
      (newestUserKey === cutTurnKey ? undefined : newestUserKey),
    drawOrder: nativeChatTurnDrawOrder(messages, turnKeys, anchoring),
    ...(partialTurnKey !== undefined ? { partialTurnKey } : {}),
    ...(cutTurnKey !== undefined ? { cutTurnKey } : {})
  }
}

/** The turn the first loaded page starts inside, once a later turn is known. */
function cutTurnItemId(
  items: readonly AgentJournalRenderItem[],
  anchors: ReadonlyMap<string, string>
): string | undefined {
  const first = items.find(
    (item) => isRootAgentJournalItem(item) && item.turnScope?.kind === 'turn'
  )
  const id = first?.turnScope?.kind === 'turn' ? first.turnScope.turnItemId : undefined
  return id !== undefined && anchors.size > 0 && !anchors.has(id) ? id : undefined
}

/** Legacy root records without named openers own no rows; preserve positional grouping. */
function namedRecordKeys(
  items: readonly AgentJournalRenderItem[],
  anchors: ReadonlyMap<string, string>
): ReadonlyMap<string, string | null> {
  const keys = new Map<string, string | null>()
  for (const item of items) {
    const anchor = anchors.get(item.itemId)
    if (anchor !== undefined) {
      keys.set(
        item.itemId,
        readAgentJournalTurn(item.body)?.userItemId === undefined ? null : anchor
      )
    }
  }
  return keys
}

function anchoringUserItems(recordKeys: ReadonlyMap<string, string | null>): ReadonlySet<string> {
  return new Set([...recordKeys.values()].filter((key) => key !== null))
}
