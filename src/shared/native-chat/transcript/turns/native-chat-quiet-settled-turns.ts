import type { AgentJournalRenderItem } from '../../../agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../agent-session/lifecycle/records/agent-session-turn-record'
import { revisedInPlace } from '../../../agent-session/view/revised-in-place-lists'
import { rowsBesideStreamedText } from '../../../agent-session/view/structured-agent-session-streamed-text-rows'
import {
  structuredAgentTurnAnchors,
  type NativeChatTurnJournal
} from './native-chat-turn-membership'
import type { NativeChatSettledTurns } from './native-chat-turn-status'

/** Settled turns without the outcome of the `quiet` ones. Unrelated row revisions keep the last
 *  turn anchors, and the last answer while the outcomes it reads are the same. */
export function createNativeChatQuietSettledTurnsReader() {
  let read: { journal: NativeChatTurnJournal; anchors: ReadonlyMap<string, string> } | null = null
  let shown: {
    from: NativeChatSettledTurns
    keys: string[]
    turns: NativeChatSettledTurns
  } | null = null
  return (
    settledTurns: NativeChatSettledTurns,
    journal: NativeChatTurnJournal,
    quiet: readonly string[]
  ): NativeChatSettledTurns => {
    if (quiet.length === 0) {
      return settledTurns
    }
    const { items, submissions, latestTurn } = journal
    const anchors =
      read?.journal.submissions === submissions &&
      read.journal.latestTurn === latestTurn &&
      (read.journal.items === items || keepsAnchors(items, read.journal.items))
        ? read.anchors
        : structuredAgentTurnAnchors(items, submissions, latestTurn)
    read = { journal, anchors }
    const keys = quiet.flatMap((turn) => {
      const anchor = anchors.get(turn)
      return anchor !== undefined && settledTurns.get(anchor) ? [anchor] : []
    })
    if (keys.length === 0) {
      return settledTurns
    }
    if (
      shown?.from !== settledTurns ||
      shown.keys.length !== keys.length ||
      shown.keys.some((key, index) => key !== keys[index])
    ) {
      const turns = new Map(settledTurns)
      keys.forEach((key) => turns.set(key, null))
      shown = { from: settledTurns, keys, turns }
    }
    return shown.turns
  }
}

/** `next` is `last` with only rows replaced that open or name no turn, or name it as before. */
function keepsAnchors(
  next: readonly AgentJournalRenderItem[],
  last: readonly AgentJournalRenderItem[]
): boolean {
  const revision = revisedInPlace(next)
  return (
    revision !== undefined &&
    rowsBesideStreamedText(revision.from) === last &&
    revision.at.every((index) => sameAnchorFacts(revision.from[index]!, next[index]!))
  )
}

function sameAnchorFacts(a: AgentJournalRenderItem, b: AgentJournalRenderItem): boolean {
  const opens = ({ body }: AgentJournalRenderItem) =>
    body.kind === 'message' && body.role === 'user'
  if (opens(a) || opens(b) || a.turnScope?.kind !== b.turnScope?.kind || a.agentId !== b.agentId) {
    return false
  }
  const before = readAgentJournalTurn(a.body)
  const after = readAgentJournalTurn(b.body)
  return (
    before?.userItemId === after?.userItemId &&
    before?.startedAt === after?.startedAt &&
    (before === null) === (after === null)
  )
}
