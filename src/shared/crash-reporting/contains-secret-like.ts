import { holdsSecretKey } from '../observability/secret-key-shapes'
import {
  BEARER_PATTERN,
  CREDENTIAL_URL_PATTERN,
  PRIVATE_KEY_PATTERNS,
  SECRET_KEY,
  SECRET_PATTERNS
} from './secret-patterns'

// A spaced colon often introduces prose in issue titles. Only accept a quoted value there.
const SECRET_ASSIGNMENT_CANDIDATE = new RegExp(
  String.raw`(\\?["'\x60])?\b(?<!\blabel:["']?)${SECRET_KEY}(?<!\bdesign[ _-]token)\1[ \t]*` +
    String.raw`(?:[:=][ \t]*(\\?["'\x60])(?![ \t])((?:(?!\2)(?:\\.|[^\\\r\n]))*)\2` +
    // An unclosed quote takes one word, so a quoted name such as `token=` does not take the prose after it.
    String.raw`|(?:=[ \t]*|[:=][ \t]*\\?["'\x60]|(:))([^\s&;,)"'\x60]+))`,
  'gi'
)
const ASSIGNMENT_PLACEHOLDER =
  /^(?:example|placeholder|(?:\[redacted.*\]|<.*>|\$\{.*\}|\$[a-z_]\w*|\{\{.*\}\})$)/i
const ALGORITHM_OR_ENCODING =
  /^(?:oauth2|sha(?:1|256|384|512)|base64(?:url)?|utf-?8|pkcs(?:8|12)|ed25519|x25519|secp256k1|aes(?:128|256)|[rhep]s256)$/i
const CODE_REFERENCE =
  /^(?:req|request|ctx|process|props|state|this|self|config|env)(?:\.[a-z_$][\w$]*)+$/i
const ISSUE_KEY = /^[A-Z][A-Z0-9]{0,9}-\d{1,6}$/

function hasSecretAssignment(value: string): boolean {
  for (const [, , , quoted, bareColon, bare] of value.matchAll(SECRET_ASSIGNMENT_CANDIDATE)) {
    const normalized = (quoted ?? bare).trim().replace(/(?<![.,;:)])[.,;:)]+$/, '')
    if (
      normalized.length >= 6 &&
      /[A-Za-z]/.test(normalized) &&
      /\d/.test(normalized) &&
      !/^https?:\/\//i.test(normalized) &&
      !ASSIGNMENT_PLACEHOLDER.test(normalized) &&
      !ALGORITHM_OR_ENCODING.test(normalized) &&
      !CODE_REFERENCE.test(normalized) &&
      !(bareColon && ISSUE_KEY.test(normalized))
    ) {
      return true
    }
  }
  return false
}

/** Whether text holds a token, key, credentialed URL or secret-shaped assignment. */
export function containsSecretLike(value: string): boolean {
  return (
    holdsSecretKey(value) ||
    hasSecretAssignment(value) ||
    [BEARER_PATTERN, ...SECRET_PATTERNS, ...PRIVATE_KEY_PATTERNS, CREDENTIAL_URL_PATTERN].some(
      (pattern) => new RegExp(pattern.source, pattern.flags.replace('g', '')).test(value)
    )
  )
}
