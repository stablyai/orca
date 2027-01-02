import { disambiguateSubagentLabels } from './native-chat-subagent-items'
import type { NativeChatSubagentEntry } from '../../native-chat-types'

export type NativeChatSubagentSwitcherItem = { id: string; label: string; depth: number }

/** Every openable subagent, each spawner's children right under it; repeated or missing names get ordinals. */
export function nativeChatSubagentSwitcherItems(
  entries: ReadonlyMap<string, NativeChatSubagentEntry>,
  openable: ReadonlySet<string>,
  chainOf: (agentId: string) => readonly string[],
  unnamed: string
): readonly NativeChatSubagentSwitcherItem[] {
  const roster = [...entries.keys(), ...Array.from(openable).filter((id) => !entries.has(id))]
  // Labels come from the whole roster, so a name keeps its ordinal while a sibling's transcript is unavailable.
  const labels = new Map(
    disambiguateSubagentLabels(roster.map((id) => entries.get(id)?.label ?? unnamed)).map(
      (label, index) => [roster[index]!, label]
    )
  )
  const ids = roster.filter((id) => openable.has(id))
  const parentOf = new Map(ids.map((id) => [id, chainOf(id).at(-2) ?? null]))
  // Each spawner's children in roster order, so placing every subagent visits each once.
  const childrenOf = new Map<string | null, string[]>()
  for (const id of ids) {
    const parent = parentOf.get(id) ?? null
    const siblings = childrenOf.get(parent)
    if (siblings) {
      siblings.push(id)
    } else {
      childrenOf.set(parent, [id])
    }
  }
  const items: NativeChatSubagentSwitcherItem[] = []
  const placed = new Set<string>()
  const place = (parent: string | null, depth: number): void => {
    for (const id of childrenOf.get(parent) ?? []) {
      if (!placed.has(id)) {
        placed.add(id)
        items.push({ id, label: labels.get(id)!, depth })
        place(id, depth + 1)
      }
    }
  }
  place(null, 0)
  // A spawner no entry names leaves its children unplaced; they list at the top level.
  for (const id of ids) {
    if (!placed.has(id)) {
      placed.add(id)
      items.push({ id, label: labels.get(id)!, depth: 0 })
      place(id, 1)
    }
  }
  return items
}
