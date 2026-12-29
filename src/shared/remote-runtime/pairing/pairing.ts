import {
  PAIRING_OFFER_VERSION,
  PairingOfferSchema,
  createPairingOfferSchema,
  type PairingOffer
} from './mobile-relay-pairing-offer'
import { normalizePairingBase64 } from './mobile-pairing-base64'
import {
  PAIRING_CODE_MAX_CHARACTERS,
  PAIRING_INPUT_MAX_CHARACTERS
} from './mobile-pairing-protocol-limits'
import { isPlainRecord } from '../../validation/plain-record'

export type PairingCodeParseFailureReason =
  | 'empty'
  | 'extra-text-or-quotes'
  | 'whitespace-in-code'
  | 'incomplete-code'
  | 'mobile-only'
  | 'expired-link'
  | 'unsupported-version'
  | 'incompatible-payload'
  | 'invalid-input'

export type ParsePairingCodeDetailedResult =
  | { ok: true; offer: PairingOffer }
  | { ok: false; reason: PairingCodeParseFailureReason }

/** `now`: the clock a host's own Relay invite was accepted by, when its local one is wrong. */
export function encodePairingOffer(offer: PairingOffer, now?: () => number): string {
  const schema = now ? createPairingOfferSchema(now) : PairingOfferSchema
  const json = JSON.stringify(schema.parse(offer))
  const base64url = Buffer.from(json, 'utf-8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
  if (base64url.length > PAIRING_CODE_MAX_CHARACTERS) {
    throw new Error('Pairing offer exceeds safe size')
  }
  // Android camera intents and Expo Router retain custom-scheme query parameters more reliably than fragments.
  return `orca://pair?code=${base64url}`
}

export function decodePairingOffer(url: string): PairingOffer {
  if (url.length > PAIRING_INPUT_MAX_CHARACTERS) {
    throw new Error('Invalid pairing URL: pairing code exceeds safe size')
  }
  const code = extractPairingCodeFromUrl(url)
  if (!code) {
    throw new Error('Invalid pairing URL: must start with orca://pair and include a pairing code')
  }
  return decodePairingBase64(code)
}

function extractPairingCodeFromUrl(url: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  // Exact pairing host prevents prefix matches such as orca://pairing from carrying runtime credentials.
  if (parsed.protocol !== 'orca:' || parsed.hostname !== 'pair') {
    return null
  }
  if (parsed.pathname !== '' && parsed.pathname !== '/') {
    return null
  }
  const code = parsed.searchParams.get('code')
  if (code) {
    return code
  }
  return parsed.hash ? parsed.hash.slice(1) || null : null
}

// Mobile paste accepts either the copied deep link or bare base64 code.
export function parsePairingCode(input: string): PairingOffer | null {
  if (input.length > PAIRING_INPUT_MAX_CHARACTERS) {
    return null
  }
  const trimmed = input.trim()
  if (!trimmed) {
    return null
  }
  try {
    if (trimmed.toLowerCase().startsWith('orca://')) {
      return decodePairingOffer(trimmed)
    }
    return decodePairingBase64(trimmed)
  } catch {
    return null
  }
}

export function parsePairingCodeDetailed(input: string): ParsePairingCodeDetailedResult {
  if (input.length > PAIRING_INPUT_MAX_CHARACTERS) {
    return { ok: false, reason: 'invalid-input' }
  }
  const trimmed = input.trim()
  if (!trimmed) {
    return { ok: false, reason: 'empty' }
  }
  if (hasSurroundingQuotesOrExtraText(trimmed)) {
    return { ok: false, reason: 'extra-text-or-quotes' }
  }

  const isOrcaUrl = trimmed.toLowerCase().startsWith('orca://')
  let code: string
  if (isOrcaUrl) {
    const extracted = extractPairingCodeFromUrl(trimmed)
    if (!extracted) {
      return { ok: false, reason: 'invalid-input' }
    }
    code = extracted
  } else {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
      return { ok: false, reason: 'invalid-input' }
    }
    code = trimmed
  }

  if (/\s/.test(code)) {
    return {
      ok: false,
      reason:
        isOrcaUrl || /^eyJ[A-Za-z0-9+/_-]{8,}/.test(code) ? 'whitespace-in-code' : 'invalid-input'
    }
  }

  let base64: string
  try {
    base64 = normalizePairingBase64(code)
  } catch {
    return {
      ok: false,
      reason:
        isOrcaUrl || /^eyJ[A-Za-z0-9+/_-]+={0,2}$/.test(code) ? 'incomplete-code' : 'invalid-input'
    }
  }

  let raw: unknown
  let json = ''
  try {
    json = decodeBase64ToUtf8(base64)
    raw = JSON.parse(json)
  } catch {
    return {
      ok: false,
      reason: isOrcaUrl || json.trimStart().startsWith('{') ? 'incomplete-code' : 'invalid-input'
    }
  }

  const validated = PairingOfferSchema.safeParse(raw)
  if (validated.success) {
    return { ok: true, offer: validated.data }
  }
  return { ok: false, reason: classifyInvalidPairingPayload(raw) }
}

function stripOuterWrappers(value: string): string {
  let start = 0
  while (start < value.length && `'"\`<`.includes(value.charAt(start))) {
    start += 1
  }
  let end = value.length
  while (end > start && `'"\`>`.includes(value.charAt(end - 1))) {
    end -= 1
  }
  return value.slice(start, end)
}

function hasSurroundingQuotesOrExtraText(trimmed: string): boolean {
  const lower = trimmed.toLowerCase()
  const pairIndex = lower.indexOf('orca://pair')
  if (pairIndex > 0) {
    return true
  }
  if (pairIndex === 0 && /['"`>]$/.test(trimmed)) {
    return true
  }
  const unwrapped = stripOuterWrappers(trimmed).trim()
  if (
    unwrapped !== trimmed &&
    (unwrapped.toLowerCase().startsWith('orca://') || /^eyJ[A-Za-z0-9+/_-]{8,}/.test(unwrapped))
  ) {
    return true
  }
  return false
}

function classifyInvalidPairingPayload(raw: unknown): PairingCodeParseFailureReason {
  if (!isPlainRecord(raw)) {
    return 'invalid-input'
  }
  if (raw.scope === 'mobile') {
    return 'mobile-only'
  }
  if (typeof raw.v === 'number' && raw.v !== PAIRING_OFFER_VERSION) {
    return 'unsupported-version'
  }
  if (isPlainRecord(raw.relay)) {
    const inviteExpiresAt = raw.relay.inviteExpiresAt
    if (typeof inviteExpiresAt === 'number' && inviteExpiresAt <= Date.now()) {
      return 'expired-link'
    }
  }
  return 'incompatible-payload'
}

function decodeBase64ToUtf8(base64: string): string {
  return typeof Buffer === 'undefined'
    ? new TextDecoder().decode(
        Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))
      )
    : Buffer.from(base64, 'base64').toString('utf-8')
}

function decodePairingBase64(base64url: string): PairingOffer {
  const base64 = normalizePairingBase64(base64url)
  return PairingOfferSchema.parse(JSON.parse(decodeBase64ToUtf8(base64)))
}
