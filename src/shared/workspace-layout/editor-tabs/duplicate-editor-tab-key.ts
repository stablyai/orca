import type { Tab } from '../tab-groups/tab-types'

/** Tabs sharing a key are copies of one tab; null for kinds that never fold. */
export function duplicateEditorTabKey(
  tab: Pick<Tab, 'groupId' | 'contentType' | 'entityId'>
): string | null {
  return tab.contentType === 'editor' ||
    tab.contentType === 'diff' ||
    tab.contentType === 'conflict-review'
    ? `${tab.groupId}\0${tab.contentType}\0${tab.entityId}`
    : null
}

/** Fold ordered duplicate tabs into the first kept ID per (groupId, contentType, entityId). */
export function foldOrderedDuplicateEditorTabs<
  T extends Pick<Tab, 'id' | 'groupId' | 'contentType' | 'entityId'>
>(ordered: readonly T[]): { aliases: Map<string, string>; aliasedEntries: Set<T> } {
  const aliases = new Map<string, string>()
  const aliasedEntries = new Set<T>()
  const kept = new Map<string, string>()
  for (const entry of ordered) {
    const key = duplicateEditorTabKey(entry)
    if (key === null) {
      continue
    }
    const first = kept.get(key)
    if (first === undefined) {
      kept.set(key, entry.id)
    } else if (first !== entry.id) {
      aliases.set(entry.id, first)
      aliasedEntries.add(entry)
    }
  }
  return { aliases, aliasedEntries }
}
