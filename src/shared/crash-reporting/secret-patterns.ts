import {
  bearerAfterEscape,
  bearerValue,
  bearerValueAfterEncodedSpace
} from '../observability/redactor'

export const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/gi
// Looser than the shared key list, which runs first.
export const SECRET_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /(?<![A-Za-z0-9])glpat-[A-Za-z0-9_-]{20,}(?:\.[0-9a-zA-Z]{2}\.[0-9a-zA-Z]{7,})?/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bxox[baprse]-[A-Za-z0-9-]{10,}/g,
  /(?<![A-Za-z0-9])xapp-\d-[A-Za-z0-9-]{10,}/g,
  /(?<![A-Za-z0-9_-])(?:xai-|lin_api_)[A-Za-z0-9]{40,}(?![A-Za-z0-9_-])/g,
  bearerValueAfterEncodedSpace(20)
]
// Run before the assignment rule, which would take only the BEGIN line of `private_key: <key>` and leave the body.
export const PRIVATE_KEY_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /-----BEGIN PGP PRIVATE KEY BLOCK-----[\s\S]*?(?:-----END PGP PRIVATE KEY BLOCK-----|$)/g,
  // The value alone. Here, because a path or label before it would take its "Bearer" and leave the value.
  new RegExp(
    String.raw`(?<=\s)(?=[\w.~+[-])(?<=${bearerAfterEscape(String.raw`\s`)})${bearerValue(20)}`,
    'gi'
  )
]
// The lookbehind starts one match per run of name characters; every word in it would rescan the run.
export const CREDENTIAL_URL_PATTERN =
  /\b(?<=(?<![A-Za-z0-9._%+-])[.%+-]*)[A-Za-z0-9._%+-]+:[A-Za-z0-9._%+-]+@(?=[^/\s]+)/g
// An env-style prefix such as NOTION_ in NOTION_TOKEN, where \b alone never matches the key word.
export const SECRET_KEY = String.raw`(?:[A-Za-z0-9_]+_)?(?:token|access[_-]?token|refresh[_-]?token|api[_-]?key|client[_-]?secret|secret|password|account[_-]?key|access[_-]?key|private[_-]?key)`
