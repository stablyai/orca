/** Orca's instructions to the receiving agent travel as the payload; they are not for people. */
export function isAgentRequestPayload(payload: string): boolean {
  if (!payload.startsWith('{"botRequest":')) {
    return false
  }
  try {
    JSON.parse(payload)
    return true
  } catch {
    return false
  }
}

/** A mail payload as a fenced block, or null when it is not shown. */
export function mailPayloadDisplayText(payload: string): string | null {
  if (isAgentRequestPayload(payload)) {
    return null
  }
  let length = 3
  for (const match of payload.matchAll(/`+/g)) {
    length = Math.max(length, match[0].length + 1)
  }
  const fence = '`'.repeat(length)
  return `${fence}\n${payload}\n${fence}`
}
