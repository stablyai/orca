import type { AgentJournalRenderItem } from '../../../agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../agent-session/lifecycle/records/agent-session-turn-record'
import { revisedInPlace } from '../../../agent-session/view/revised-in-place-lists'
import { rowsBesideStreamedText } from '../../../agent-session/view/structured-agent-session-streamed-text-rows'
import {
  structuredAgentTurnAnchors,
  type NativeChatTurnJournal
} from './native-chat-turn-membership'
import type { NativeChatSettledTurn, NativeChatSettledTurns } from './native-chat-turn-status'

/** Settled turns without the outcome of the `quiet` ones. Unrelated row revisions keep the last
 *  turn anchors, and fresh timing maps get a zero-copy view instead of cloning every settled turn. */
export function createNativeChatQuietSettledTurnsReader() {
  let read: { journal: NativeChatTurnJournal; anchors: ReadonlyMap<string, string> } | null = null
  let shown: {
    from: NativeChatSettledTurns
    quiet: ReadonlySet<string>
    turns: NativeChatSettledTurns
  } | null = null
  return (
    settledTurns: NativeChatSettledTurns,
    journal: NativeChatTurnJournal,
    quiet: readonly string[]
  ): NativeChatSettledTurns => {
    if (quiet.length === 0) {
      shown = null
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
    const keys = new Set<string>()
    for (const turn of quiet) {
      const anchor = anchors.get(turn)
      if (anchor !== undefined && settledTurns.get(anchor)) {
        keys.add(anchor)
      }
    }
    if (keys.size === 0) {
      shown = null
      return settledTurns
    }
    const prior = shown
    const quietKeys = prior !== null && sameQuietKeys(prior.quiet, keys) ? prior.quiet : keys
    if (prior !== null && prior.from === settledTurns && prior.quiet === quietKeys) {
      return prior.turns
    }
    const turns = quietSettledTurnsView(settledTurns, quietKeys)
    shown = { from: settledTurns, quiet: quietKeys, turns }
    return turns
  }
}

function sameQuietKeys(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) {
    return false
  }
  for (const key of b) {
    if (!a.has(key)) {
      return false
    }
  }
  return true
}

/** O(1) read-only overlay hiding `quiet` keys as `null` without cloning `base`.
 *  Every key in `quiet` is already present in `base`. */
function quietSettledTurnsView(
  base: NativeChatSettledTurns,
  quiet: ReadonlySet<string>
): NativeChatSettledTurns {
  const entries = function* (): Generator<[string, NativeChatSettledTurn | null], undefined> {
    for (const [key, value] of base) {
      yield [key, quiet.has(key) ? null : value]
    }
    return undefined
  }
  const view: NativeChatSettledTurns = {
    get size() {
      return base.size
    },
    has: (key) => base.has(key),
    get: (key) => (quiet.has(key) ? null : base.get(key)),
    keys: () => base.keys(),
    *values() {
      for (const [key, value] of base) {
        yield quiet.has(key) ? null : value
      }
      return undefined
    },
    entries,
    [Symbol.iterator]: entries,
    forEach(callbackfn, thisArg) {
      base.forEach((value, key) => {
        callbackfn.call(thisArg, quiet.has(key) ? null : value, key, view)
      })
    }
  }
  return view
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
