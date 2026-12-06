const AGENT_REQUEST_PREFIX = '{"botRequest":'

/** Orca's instructions to the receiving agent travel as the payload; they are not for people. */
function isAgentRequestPayload(payload: string, cut: boolean): boolean {
  if (!payload.startsWith(AGENT_REQUEST_PREFIX)) {
    return false
  }
  if (cut) {
    return true
  }
  try {
    JSON.parse(payload)
    return true
  } catch {
    return false
  }
}

/** A mail payload as a fenced block, or null when it is not shown. `cut` marks a shortened payload. */
export function mailPayloadDisplayText(payload: string, cut: boolean): string | null {
  if (isAgentRequestPayload(payload, cut)) {
    return null
  }
  let length = 3
  for (const match of payload.matchAll(/`+/g)) {
    length = Math.max(length, match[0].length + 1)
  }
  const fence = '`'.repeat(length)
  return `${fence}\n${payload}\n${fence}`
}
