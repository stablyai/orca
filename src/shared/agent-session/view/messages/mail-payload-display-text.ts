const INTERNAL_MAIL_PAYLOAD_KEYS = new Set([
  'botRequest',
  'botAnswer',
  'botItems',
  'sideChatHandover',
  'approval',
  '_orcaLifecycleRejection',
  'workerSettings',
  'dispatchId',
  'taskId',
  'stopReason',
  'failureKind',
  'turnOutcome',
  'stalledSince',
  'orcaContinues',
  'autoContinued',
  'autoContinueExhausted',
  'continueCancelled',
  'ownerSourced',
  'itemOwner',
  'askedInConversation',
  'orchestration'
])

function unescapeJsonKey(raw: string): string {
  if (!raw.includes('\\')) {
    return raw
  }
  try {
    const parsed: unknown = JSON.parse(`"${raw}"`)
    return typeof parsed === 'string' ? parsed : raw
  } catch {
    return raw
  }
}

function readTopLevelJsonKeys(raw: string): string[] {
  const keys: string[] = []
  let depth = 0
  let expectKey = true
  let i = 1
  while (i < raw.length) {
    const ch = raw[i]!
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1
      continue
    }
    if (depth === 0 && expectKey) {
      if (ch !== '"') {
        break
      }
      const start = i + 1
      i = start
      let escaped = false
      while (i < raw.length) {
        const c = raw[i]!
        if (escaped) {
          escaped = false
        } else if (c === '\\') {
          escaped = true
        } else if (c === '"') {
          break
        }
        i += 1
      }
      if (i >= raw.length) {
        break
      }
      const rawKey = raw.slice(start, i)
      i += 1
      while (i < raw.length && /\s/.test(raw[i]!)) {
        i += 1
      }
      if (raw[i] !== ':') {
        break
      }
      keys.push(unescapeJsonKey(rawKey))
      expectKey = false
      i += 1
      continue
    }
    if (ch === '"') {
      i += 1
      let escaped = false
      while (i < raw.length) {
        const c = raw[i]!
        if (escaped) {
          escaped = false
        } else if (c === '\\') {
          escaped = true
        } else if (c === '"') {
          break
        }
        i += 1
      }
      i += 1
      continue
    }
    if (ch === '{' || ch === '[') {
      depth += 1
    } else if (ch === '}' || ch === ']') {
      if (depth === 0) {
        break
      }
      depth -= 1
    } else if (ch === ',' && depth === 0) {
      expectKey = true
    }
    i += 1
  }
  return keys
}

function isInternalMailPayloadKeys(keys: readonly string[]): boolean {
  if (
    keys.some((key) => INTERNAL_MAIL_PAYLOAD_KEYS.has(key) || key.startsWith('workerSettings.'))
  ) {
    return true
  }
  const has = (key: string) => keys.includes(key)
  return (
    (has('reportId') && (has('outcome') || has('status'))) || (has('requestId') && has('sessionId'))
  )
}

/** Orca's internal control payloads are for the runtime and receiving agent, not for people. */
export function isInternalMailPayload(payload: string, options?: { truncated?: boolean }): boolean {
  const trimmed = payload.trim()
  if (!trimmed.startsWith('{')) {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(trimmed)
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      isInternalMailPayloadKeys(Object.keys(parsed))
    )
  } catch {
    return options?.truncated === true && isInternalMailPayloadKeys(readTopLevelJsonKeys(trimmed))
  }
}

/** A mail payload as a fenced block, or null when it is not shown. */
export function mailPayloadDisplayText(
  payload: string,
  options?: { truncated?: boolean }
): string | null {
  if (isInternalMailPayload(payload, options)) {
    return null
  }
  let length = 3
  for (const match of payload.matchAll(/`+/g)) {
    length = Math.max(length, match[0].length + 1)
  }
  const fence = '`'.repeat(length)
  return `${fence}\n${payload}\n${fence}`
}
