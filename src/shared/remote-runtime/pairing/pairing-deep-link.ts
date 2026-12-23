import {
  parseHostAccessLink,
  type HostAccessLinkErrorKind,
  type RemotePairingEndpointKind
} from './remote-pairing-address'

export const REMOTE_PAIR_NAME_MAX_LENGTH = 80
export const REMOTE_PAIR_SOURCE_MAX_LENGTH = 64

export type RemotePairDeepLink = {
  ok: true
  /** The original access link, trimmed. Extra `name`/`source` params are ignored by pairing parsing. */
  accessLink: string
  name: string | null
  source: string | null
  displayEndpoint: string
  endpointKind: RemotePairingEndpointKind
}

export type RemotePairDeepLinkFailure = {
  ok: false
  kind: HostAccessLinkErrorKind
  message: string
}

export type RemotePairDeepLinkPayload = RemotePairDeepLink | RemotePairDeepLinkFailure

export type RemotePairPrefill = Pick<RemotePairDeepLink, 'accessLink' | 'name' | 'source'>

const CONTROL_AND_BIDI_CHARS_RE =
  // oxlint-disable-next-line no-control-regex -- control and bidi characters are what this strips.
  /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g
const SOURCE_RE = /^[a-z0-9][a-z0-9._-]*$/

function sanitizeName(value: string | null): string | null {
  if (!value) {
    return null
  }
  const cleaned = value
    .replace(CONTROL_AND_BIDI_CHARS_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, REMOTE_PAIR_NAME_MAX_LENGTH)
    .trim()
  return cleaned || null
}

function sanitizeSource(value: string | null): string | null {
  if (!value) {
    return null
  }
  const cleaned = value.trim().toLowerCase()
  if (cleaned.length > REMOTE_PAIR_SOURCE_MAX_LENGTH || !SOURCE_RE.test(cleaned)) {
    return null
  }
  return cleaned
}

function invalidInput(message: string): RemotePairDeepLinkFailure {
  return { ok: false, kind: 'invalid-input', message }
}

/**
 * Parses an `orca://pair?...` link without decoding or logging its code. Returns null for other
 * deep links so the caller can keep routing them; malformed pair links return a typed failure.
 */
export function parseRemotePairDeepLink(input: string): RemotePairDeepLinkPayload | null {
  const trimmed = input.trim()
  if (!trimmed || !trimmed.toLowerCase().startsWith('orca://pair')) {
    return null
  }
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return invalidInput('Enter a valid Orca pairing link.')
  }
  if (url.protocol !== 'orca:' || url.hostname !== 'pair') {
    return null
  }
  if (
    (url.pathname !== '' && url.pathname !== '/') ||
    url.username !== '' ||
    url.password !== '' ||
    url.port !== ''
  ) {
    return invalidInput('Enter a valid Orca pairing link.')
  }

  const parsed = parseHostAccessLink(trimmed)
  if (!parsed.ok) {
    return { ok: false, kind: parsed.kind, message: parsed.message }
  }
  return {
    ok: true,
    accessLink: trimmed,
    name: sanitizeName(url.searchParams.get('name')),
    source: sanitizeSource(url.searchParams.get('source')),
    displayEndpoint: parsed.value.displayEndpoint,
    endpointKind: parsed.value.endpointKind
  }
}
