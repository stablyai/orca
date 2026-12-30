/** Written by Orca alone, for the receiving agent or for itself. */
const ORCAS_FIELDS = [
  'botRequest',
  'botAnswer',
  'botRequestNotice',
  'aboutRequest',
  'botItems',
  'workerSettings'
]
// An answer names its request beside it.
const ORCAS_FROM_HERE = new RegExp(
  `,?("requestId":"[^"]*","botAnswer"|"(${ORCAS_FIELDS.join('|')})"):.*$`,
  's'
)

/** What the sender wrote, without Orca's own fields; null when nothing is left. */
function payloadForPeople(payload: string): string | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    // Not JSON, or cut short on a shortened chat row.
    const theirs = payload.replace(ORCAS_FROM_HERE, '')
    return theirs === '{' ? null : theirs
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
  if ('botItems' in parsed) {
    return null
  }
  const hidden = new Set([...ORCAS_FIELDS, ...('botAnswer' in parsed ? ['requestId'] : [])])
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
