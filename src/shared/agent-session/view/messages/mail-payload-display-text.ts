import { isPlainRecord } from '../../../validation/plain-record'

/** What Orca writes for itself: the fields that show it, then what may stand beside them. A notice is
 *  here only where its text tells people all of it but Orca's ids. */
const ORCAS_OWN: readonly (readonly [readonly string[], readonly string[]])[] = [
  [['aboutRequest'], []],
  [['botAnswer', 'requestId'], ['aboutRequest']],
  [['botRequestNotice'], ['aboutRequest']],
  [['botItems'], ['itemOwner', 'ownerSourced', 'images', 'askedInConversation', 'isFor']],
  [['botWish'], ['askedInConversation', 'isFor']],
  [['workerSettings'], []],
  [
    ['sideChatHandover', 'botId', 'reason'],
    [
      'runIds',
      'dispatchIds',
      'itemNumbers',
      'automationIds',
      'questionMessageIds',
      'incomingRequestIds'
    ]
  ],
  [
    ['automationId', 'runId', 'notice', 'promptId'],
    ['chatSessionId', 'what']
  ],
  [['automationId', 'runId', 'notice', 'turnItemId', 'waitedMs'], ['chatSessionId']],
  [
    ['automationId', 'runId', 'notice', 'blockedReason'],
    ['terminalPaneKey', 'what']
  ]
]

/** Whether a complete payload holds nothing but such fields; one with anything else is shown whole. */
export function isOrcasOwnPayload(payload: string): boolean {
  try {
    const parsed: unknown = JSON.parse(payload)
    return (
      isPlainRecord(parsed) &&
      ORCAS_OWN.some(
        ([own, beside]) =>
          own.every((field) => field in parsed) &&
          Object.keys(parsed).every((field) => own.includes(field) || beside.includes(field))
      )
    )
  } catch {
    return false
  }
}

/** Orca's instructions to the receiving agent are not for people; the sender's own payload beside them is. */
function payloadForPeople(payload: string): string | null {
  if (!payload.startsWith('{"botRequest":')) {
    return isOrcasOwnPayload(payload) ? null : payload
  }
  try {
    const request: { senderPayload?: unknown } = JSON.parse(payload)
    const { senderPayload } = request
    if (senderPayload === undefined) {
      return null
    }
    return typeof senderPayload === 'string' ? senderPayload : JSON.stringify(senderPayload)
  } catch {
    // Cut short on a shortened chat row.
    return null
  }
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
