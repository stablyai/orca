const AGENT_REQUEST_PREFIX = '{"botRequest":'
const IMAGES = ',"images":['
const STRING = String.raw`"(?:[^"\\]|\\.)*"`
const CUT_STRING = String.raw`"(?:[^"\\]|\\.)*\\?`
const FIELD = `${STRING}:${STRING}`
const WHOLE_FIELDS = new RegExp(`^\\{"botRequest":(?:\\{(?:${FIELD},)*)?`)
const LAST_FIELD = new RegExp(`^${FIELD}\\}`)
const CUT_FIELD = new RegExp(`^(?:${STRING}:)?(?:${STRING}|${CUT_STRING})?$`)

/** A shortened payload cannot be parsed, so it must be a prefix of the request shape Orca writes. */
function isCutAgentRequest(payload: string): boolean {
  const rest = payload.slice(WHOLE_FIELDS.exec(payload)?.[0].length ?? 0)
  const last = LAST_FIELD.exec(rest)
  if (!last) {
    return CUT_FIELD.test(rest)
  }
  const tail = rest.slice(last[0].length)
  return IMAGES.startsWith(tail) || tail.startsWith(IMAGES)
}

/** Orca's instructions to the receiving agent travel as the payload; they are not for people. */
function isAgentRequestPayload(payload: string, cut: boolean): boolean {
  if (!payload.startsWith(AGENT_REQUEST_PREFIX)) {
    return false
  }
  if (cut) {
    return isCutAgentRequest(payload)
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
