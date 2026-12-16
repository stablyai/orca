// Show each restart's resume as one derived row: Orca's resume message, its notes and its failed starts
// fold into it, and the latest outcome wins. Derived at view time so old journals read the same.

import { readWholeAgentSessionFailureFact } from '../../../agent-session/failures/agent-session-failure'
import { agentSessionUnresolvedFailureRows } from '../../../agent-session/failures/agent-session-visible-failures'
import type { AgentSessionFailureSentence } from '../../../agent-session/failures/agent-session-failure-words'
import { isStructuredAgentSessionStartFailureRow } from '../../../agent-session/failures/structured-agent-session-start-failure-row-key'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../agent-session/journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../../agent-session/journal/agent-session-journal-producer'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalRenderItem
} from '../../../agent-session/journal/agent-session-journal-types'
import {
  AGENT_SESSION_RESTART_CONTINUATION_ASKED_NOTE,
  AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE,
  AGENT_SESSION_RESTART_CONTINUATION_UNCONFIRMED_NOTE,
  AGENT_SESSION_RESTART_NOT_CONNECTED_NOTE,
  isRestartContinuationInstruction
} from '../../../agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { hostStatesTurnScopes } from '../turns/native-chat-turn-membership'
import { RESTART_CONTINUATION_ROW_PREFIX } from '../../../agent-session/lifecycle/stopping/agent-session-stop-row-identity'
import {
  noteStreamedTextRevision,
  rowsBesideStreamedText
} from '../../../agent-session/view/structured-agent-session-streamed-text-rows'
import {
  noteRevisedInPlace,
  revisedInPlace
} from '../../../agent-session/view/revised-in-place-lists'

const RESTART_CONTINUATION_ROW = 'restart-continuation-row:'

function isRootUserMessage(item: AgentJournalRenderItem): boolean {
  return item.body.kind === 'message' && item.body.role === 'user' && isRootAgentJournalItem(item)
}

function isInstruction(item: AgentJournalRenderItem): boolean {
  const { body } = item
  if (body.kind !== 'message' || body.blocks.length !== 1 || !isRootUserMessage(item)) {
    return false
  }
  const [block] = body.blocks
  return block?.type === 'text' && isRestartContinuationInstruction(block.text)
}

function isRestartNote(item: AgentJournalRenderItem): boolean {
  const identity = parseAgentJournalItemKey(item.itemId)
  return (
    identity?.provider === 'orca' &&
    identity.clientMessageId.startsWith(RESTART_CONTINUATION_ROW_PREFIX)
  )
}

/** The artifacts that decide a row: the first one names it, the latest outcome words it. */
type Episode = {
  first: AgentJournalRenderItem
  outcome?: AgentJournalRenderItem
  failed?: AgentJournalRenderItem
}

const rowCache = new WeakMap<
  AgentJournalRenderItem,
  {
    outcome?: AgentJournalRenderItem
    failed?: AgentJournalRenderItem
    statesScopes: boolean
    row: AgentJournalRenderItem
  }
>()

// A failed restart row's folded start-failure row, which keeps its own place in the journal.
const foldedFailures = new WeakMap<AgentJournalRenderItem, string>()

function episodeRow(
  { first, outcome, failed }: Episode,
  statesScopes: boolean
): AgentJournalRenderItem {
  const cached = rowCache.get(first)
  if (
    cached &&
    cached.outcome === outcome &&
    cached.failed === failed &&
    cached.statesScopes === statesScopes
  ) {
    return cached.row
  }
  const note = outcome?.body.kind === 'status' ? outcome.body : undefined
  const failedOutcome = outcome !== undefined && (outcome === failed || note?.tone === 'error')
  const failure =
    failedOutcome && failed?.body.kind === 'status'
      ? readWholeAgentSessionFailureFact(failed.body.failure)
      : undefined
  const body: AgentJournalItemBody = !failedOutcome
    ? note?.tone === 'warning'
      ? {
          kind: 'status',
          text: AGENT_SESSION_RESTART_CONTINUATION_UNCONFIRMED_NOTE,
          tone: 'warning'
        }
      : { kind: 'status', text: AGENT_SESSION_RESTART_CONTINUATION_ASKED_NOTE, tone: 'notice' }
    : {
        kind: 'status',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a view-only row; its failure feeds Details, never its words.
        text: (note?.text === AGENT_SESSION_RESTART_NOT_CONNECTED_NOTE
          ? AGENT_SESSION_RESTART_NOT_CONNECTED_NOTE
          : AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE) as AgentSessionFailureSentence,
        tone: 'error',
        ...(failure ? { failure } : {})
      }
  const row: AgentJournalRenderItem = {
    itemId: agentJournalItemKey({
      provider: 'orca',
      clientMessageId: `${RESTART_CONTINUATION_ROW}${first.itemId}`
    }),
    revision: 0,
    body,
    sequence: first.sequence,
    ...(first.sequenceIndex === undefined ? {} : { sequenceIndex: first.sequenceIndex }),
    observedAt: (outcome ?? first).observedAt,
    // A scope on a journal that states none would change how every other row is placed.
    ...(statesScopes ? { turnScope: AGENT_JOURNAL_THREAD_SCOPE } : {})
  }
  rowCache.set(first, { outcome, failed, statesScopes, row })
  if (failure && failed) {
    foldedFailures.set(row, failed.itemId)
  }
  return row
}

/** Per input row: its output position, or -1 when folded away; rows that start an episode carry its row. */
type Placement = { at: Int32Array; rows: ReadonlyMap<number, AgentJournalRenderItem> }

function placeEpisodes(items: readonly AgentJournalRenderItem[]): Placement | null {
  const starts = new Map<number, Episode>()
  const folded = new Set<number>()
  let open: Episode | null = null
  let instructed = false
  items.forEach((item, index) => {
    const instruction = isInstruction(item)
    if (!instruction && isRootUserMessage(item)) {
      open = null
      instructed = false
      return
    }
    // Only status rows can be notes or failed starts; skip parsing every other row's key.
    const status = !instruction && item.body.kind === 'status'
    const note = status && isRestartNote(item)
    const failedStart =
      status && instructed && !note && isStructuredAgentSessionStartFailureRow(item.itemId)
    if (!instruction && !note && !failedStart) {
      return
    }
    folded.add(index)
    if (!open) {
      open = { first: item }
      starts.set(index, open)
    }
    if (instruction) {
      instructed = true
      open.outcome = undefined
      open.failed = undefined
    } else {
      open.outcome = item
      open.failed = failedStart ? item : open.failed
    }
  })
  if (folded.size === 0) {
    return null
  }
  const statesScopes = hostStatesTurnScopes(items)
  const at = new Int32Array(items.length)
  const rows = new Map<number, AgentJournalRenderItem>()
  let position = 0
  items.forEach((_item, index) => {
    const episode = starts.get(index)
    if (episode) {
      rows.set(index, episodeRow(episode, statesScopes))
      at[index] = position++
    } else {
      at[index] = folded.has(index) ? -1 : position++
    }
  })
  return { at, rows }
}

const foldedFrom = new WeakMap<
  readonly AgentJournalRenderItem[],
  readonly AgentJournalRenderItem[]
>()
const placements = new WeakMap<readonly AgentJournalRenderItem[], Placement | null>()
const shownRows = new WeakMap<
  readonly AgentJournalRenderItem[],
  { placement: Placement; rows: readonly AgentJournalRenderItem[] }
>()

/** Fold each restart's resume artifacts into one row. Runs after the cut-turn pass, which reads the raw notes.
 *  Returns the same items reference when there is nothing to fold. */
export function withNativeChatRestartContinuationRows(
  items: readonly AgentJournalRenderItem[]
): readonly AgentJournalRenderItem[] {
  // Placement reads no reply text, so a streaming reply's windows reuse it.
  const base = rowsBesideStreamedText(items)
  let placement = placements.get(base)
  if (placement === undefined) {
    placement = placeEpisodes(base)
    placements.set(base, placement)
  }
  if (!placement) {
    return items
  }
  const shown = rowsWithEpisodes(items, placement)
  if (base !== items) {
    noteStreamedTextRevision(shown, rowsWithEpisodes(base, placement))
  }
  return shown
}

function rowsWithEpisodes(
  items: readonly AgentJournalRenderItem[],
  placement: Placement
): readonly AgentJournalRenderItem[] {
  const cached = shownRows.get(items)
  if (cached?.placement === placement) {
    return cached.rows
  }
  const revised = revisedInPlace(items)
  const prior = revised && shownRows.get(revised.from)
  const rows =
    (revised &&
      prior?.placement === placement &&
      reviseRows(items, revised.at, prior.rows, placement)) ||
    items.flatMap((item, index) => {
      const episode = placement.rows.get(index)
      return episode ? [episode] : placement.at[index] === -1 ? [] : [item]
    })
  shownRows.set(items, { placement, rows })
  foldedFrom.set(rows, items)
  return rows
}

/** Rows revised in place outside any episode keep their place; a revised artifact rebuilds. */
function reviseRows(
  items: readonly AgentJournalRenderItem[],
  at: readonly number[],
  prior: readonly AgentJournalRenderItem[],
  placement: Placement
): readonly AgentJournalRenderItem[] | undefined {
  const rows = prior.slice()
  const positions: number[] = []
  for (const index of at) {
    const position = placement.at[index]
    if (position === undefined || position === -1 || placement.rows.has(index)) {
      return undefined
    }
    rows[position] = items[index]!
    positions.push(position)
  }
  noteRevisedInPlace(rows, prior, positions)
  return rows
}

/** Failure rows no later successful turn resolved, read in journal order and named as shown:
 *  a restart row stands for the failed start it folds, wherever that start fell. */
export function nativeChatUnresolvedFailureRows(
  shown: readonly AgentJournalRenderItem[],
  options: { sentMessages: boolean }
): string[] {
  const journal = foldedFrom.get(shown)
  const unresolved = agentSessionUnresolvedFailureRows(journal ?? shown, options)
  if (journal) {
    const ids = new Set(unresolved)
    for (const row of shown) {
      const failure = foldedFailures.get(row)
      if (failure !== undefined && ids.has(failure)) {
        unresolved.push(row.itemId)
      }
    }
  }
  return unresolved
}
