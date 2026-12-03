import type { SessionOptionSelectChoice } from '../native-chat-session-options'

/** For rows whose name another row in `rows` also has, the text that tells them apart: the
 *  catalog's description (OMP puts the provider there), else the model id. Other rows get none. */
export function nativeChatModelDuplicateNameDetails(
  rows: readonly SessionOptionSelectChoice[],
  name: (choice: SessionOptionSelectChoice) => string
): ReadonlyMap<string, string> {
  const named = rows.map((row) => ({
    row,
    name: name(row),
    description: row.description?.trim() ?? ''
  }))
  const counts = new Map<string, number>()
  for (const { name: key, description } of named) {
    counts.set(key, (counts.get(key) ?? 0) + 1)
    counts.set(`${key}\u0000${description}`, (counts.get(`${key}\u0000${description}`) ?? 0) + 1)
  }
  const details = new Map<string, string>()
  for (const { row, name: key, description } of named) {
    if ((counts.get(key) ?? 0) > 1) {
      // Why: a description two same-name rows share would leave them identical, so fall back to the id.
      const unique = description && counts.get(`${key}\u0000${description}`) === 1
      details.set(row.value, unique ? description : row.value)
    }
  }
  return details
}
