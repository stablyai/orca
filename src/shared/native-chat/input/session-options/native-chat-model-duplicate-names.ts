import type { SessionOptionSelectChoice } from '../native-chat-session-options'

/** For rows whose name another row in `rows` also has, the text that tells them apart: the
 *  catalog's description (OMP puts the provider there), else the model id. Other rows get none. */
export function nativeChatModelDuplicateNameDetails(
  rows: readonly SessionOptionSelectChoice[],
  name: (choice: SessionOptionSelectChoice) => string
): ReadonlyMap<string, string> {
  const counts = new Map<string, number>()
  for (const row of rows) {
    const key = name(row)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const details = new Map<string, string>()
  for (const row of rows) {
    if ((counts.get(name(row)) ?? 0) > 1) {
      details.set(row.value, row.description?.trim() || row.value)
    }
  }
  return details
}
