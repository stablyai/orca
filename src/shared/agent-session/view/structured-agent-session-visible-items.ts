import { isAgentSessionContextClear } from '../conversation-context/agent-session-context-clear'
import { isRootAgentJournalItem } from '../journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import { automaticSwitchMovedTurnItemId } from '../journal/automatic-switch-note'

export function indexTranscriptBoundaries(items: readonly AgentJournalRenderItem[]) {
  const clearSequences: number[] = []
  let dividers: Map<string, AgentJournalRenderItem> | undefined
  for (const item of items) {
    if (isAgentSessionContextClear(item.body)) {
      clearSequences.push(item.sequence)
    }
    const cut = automaticSwitchMovedTurnItemId(item)
    if (cut) {
      ;(dividers ??= new Map()).set(cut, item)
    }
  }
  return { clearSequences, dividers }
}

export function visibleTranscriptItems(
  items: readonly AgentJournalRenderItem[],
  inPlace: ReadonlySet<string>,
  rejected: ReadonlySet<string>,
  replacedFailures: ReadonlySet<string>,
  dividers: ReadonlyMap<string, AgentJournalRenderItem> | undefined
) {
  const journalled = new Set<string>()
  const visibleItems: AgentJournalRenderItem[] = []
  const unsentItems: AgentJournalRenderItem[] = []
  let pending: AgentJournalRenderItem | undefined
  const placedDividers = dividers && new Set<AgentJournalRenderItem>()
  for (const item of items) {
    if (inPlace.has(item.itemId)) {
      unsentItems.push(item)
    } else if (!rejected.has(item.itemId) && !replacedFailures.has(item.itemId)) {
      journalled.add(item.itemId)
      // A receipt can arrive after the user row. Place its divider at that row in this pass.
      if (dividers) {
        if (placedDividers?.has(item)) {
          continue
        }
        if (pending === item) {
          pending = undefined
        } else if (
          pending &&
          item.body.kind === 'message' &&
          item.body.role === 'user' &&
          isRootAgentJournalItem(item)
        ) {
          visibleItems.push({
            ...pending,
            sequence: item.sequence,
            sequenceIndex: (item.sequenceIndex ?? 0) - 0.5
          })
          placedDividers?.add(pending)
          pending = undefined
        }
        pending = dividers.get(item.itemId) ?? pending
      }
      visibleItems.push(item)
    }
  }
  return { visibleItems, unsentItems, journalled }
}
