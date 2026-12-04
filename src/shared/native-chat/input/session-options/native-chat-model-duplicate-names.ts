import type { SessionOptionSelectChoice } from '../native-chat-session-options'

/**
 * Details for rows which share a visible name (one model from two providers): their descriptions,
 * or every row's full id when the group's descriptions don't tell them all apart. Ids are unique.
 */
export function duplicateNameDetails<T>(
  rows: readonly T[],
  name: (row: T) => string,
  description: (row: T) => string | undefined,
  id: (row: T) => string
): ReadonlyMap<T, string> {
  const groups = new Map<string, T[]>()
  for (const row of rows) {
    groups.set(name(row), [...(groups.get(name(row)) ?? []), row])
  }
  const details = new Map<T, string>()
  for (const group of groups.values()) {
    if (group.length < 2) {
      continue
    }
    const shown = group.map((row) => description(row)?.trim() || id(row))
    const distinct = new Set(shown).size === group.length
    group.forEach((row, index) => details.set(row, distinct ? shown[index] : id(row)))
  }
  return details
}

export function nativeChatModelDuplicateNameDetails(
  rows: readonly SessionOptionSelectChoice[],
  name: (choice: SessionOptionSelectChoice) => string
): ReadonlyMap<string, string> {
  const details = duplicateNameDetails(
    rows,
    name,
    (row) => row.description,
    (row) => row.value
  )
  return new Map([...details].map(([row, detail]) => [row.value, detail]))
}
