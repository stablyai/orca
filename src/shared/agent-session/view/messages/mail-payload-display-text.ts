/** Written by Orca alone, for the receiving agent or for itself, each with what stands beside it. */
const ORCAS_FIELDS: Record<string, readonly string[]> = {
  botRequest: [],
  botAnswer: ['requestId'],
  botRequestNotice: [],
  aboutRequest: [],
  botItems: ['itemOwner', 'ownerSourced', 'images', 'askedInConversation', 'isFor'],
  workerSettings: []
}
// In a row cut short: Orca's come first, but for the settings it adds after a sender's own.
const STARTS_WITH_ORCAS = new RegExp(
  `^\\{("requestId":"[^"]*","botAnswer"|"(${Object.keys(ORCAS_FIELDS).join('|')})"):`
)
const SETTINGS_AT_END =
  /,"workerSettings":(?:\{(?:"(?:requested|configured|runtime)":.*|[^{}:]*))?$/s

/** What the sender wrote, without Orca's own fields; null when nothing is left. */
function payloadForPeople(payload: string): string | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    // Not JSON, or cut short on a shortened chat row.
    return STARTS_WITH_ORCAS.test(payload) ? null : payload.replace(SETTINGS_AT_END, '')
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return payload
  }
  if ('botRequest' in parsed) {
    const theirs = 'senderPayload' in parsed ? parsed.senderPayload : undefined
    return theirs === undefined || typeof theirs === 'string'
      ? (theirs ?? null)
      : JSON.stringify(theirs)
  }
  const hidden = new Set(
    Object.entries(ORCAS_FIELDS).flatMap(([field, beside]) =>
      field in parsed ? [field, ...beside] : []
    )
  )
  const fields = Object.entries(parsed)
  const theirs = fields.filter(([field]) => !hidden.has(field))
  if (theirs.length === fields.length) {
    return payload
  }
  return theirs.length > 0 ? JSON.stringify(Object.fromEntries(theirs)) : null
}

/** A mail payload as a fenced block, or null when it is not shown. */
export function mailPayloadDisplayText(rawPayload: string): string | null {
  const payload = payloadForPeople(rawPayload)
  if (payload === null) {
    return null
  }
  let length = 3
  for (const match of payload.matchAll(/`+/g)) {
    length = Math.max(length, match[0].length + 1)
  }
  const fence = '`'.repeat(length)
  return `${fence}\n${payload}\n${fence}`
}
