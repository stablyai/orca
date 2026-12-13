export function isJsonPayload(payload: string): boolean {
  try {
    JSON.parse(payload)
    return true
  } catch {
    return false
  }
}

/** A mail payload as a fenced block, or null when it is not shown. */
export function mailPayloadDisplayText(
  payload: string,
  showJson: boolean,
  truncated: boolean,
  payloadIsJson?: boolean
): string | null {
  // Older hosts sent only the prefix. Keep their object/array fallback for those rows.
  if (
    !showJson &&
    (truncated ? (payloadIsJson ?? /^\s*[[{]/.test(payload)) : isJsonPayload(payload))
  ) {
    return null
  }
  let length = 3
  for (const match of payload.matchAll(/`+/g)) {
    length = Math.max(length, match[0].length + 1)
  }
  const fence = '`'.repeat(length)
  return `${fence}\n${payload}\n${fence}`
}
