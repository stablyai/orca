import type { SessionOptionSelectChoice } from '../native-chat-session-options'

export function isNativeChatModelCreditMultiplier(description: string | undefined): boolean {
  return /^x\d+(?:\.\d+)?(?:\s+credits?)?$/i.test(description?.trim() ?? '')
}

/** Details distinguish catalog rows which share the same visible model name, and always show a credit multiplier. */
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
    if ((counts.get(name(row)) ?? 0) > 1 || isNativeChatModelCreditMultiplier(row.description)) {
      details.set(row.value, row.description?.trim() || row.value)
    }
  }
  return details
}
