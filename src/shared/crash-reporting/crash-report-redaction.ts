import type {
  CrashReportBreadcrumb,
  CrashReportBreadcrumbInput,
  CrashReportDetailValue
} from './crash-reporting'
import {
  QUOTED_FORWARD_SLASH_WSL_PATH_SOURCE,
  redactStackFramePaths,
  UNQUOTED_FORWARD_SLASH_WSL_PATH_SOURCE
} from '../observability/server-path-redaction'
import { NEXT_DIAGNOSTIC, NEXT_LINE } from '../observability/credential-assignment-redaction'
import { holdsSecretKey, replaceSecretKeys } from '../observability/secret-key-shapes'
import { sliceAtCodeUnitLimit } from '../text/surrogate-safe-text-slice'

const MAX_STRING_DETAIL_LENGTH = 240
const MAX_STACK_DETAIL_LENGTH = 4_000
const MAX_BREADCRUMB_NAME_LENGTH = 80
const MAX_BREADCRUMBS = 30

const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/gi
// Looser than the shared key list, which runs first.
const SECRET_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /(?<![A-Za-z0-9])glpat-[A-Za-z0-9_-]{20,}(?:\.[0-9a-zA-Z]{2}\.[0-9a-zA-Z]{7,})?/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bxox[baprse]-[A-Za-z0-9-]{10,}/g,
  /(?<![A-Za-z0-9])xapp-\d-[A-Za-z0-9-]{10,}/g,
  /(?<![A-Za-z0-9_-])(?:xai-|lin_api_)[A-Za-z0-9]{40,}(?![A-Za-z0-9_-])/g
]
// Run before the assignment rule, which would take only the BEGIN line of `private_key: <key>` and leave the body.
const PRIVATE_KEY_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /-----BEGIN PGP PRIVATE KEY BLOCK-----[\s\S]*?(?:-----END PGP PRIVATE KEY BLOCK-----|$)/g
]
// The lookbehind starts one match per run of name characters; every word in it would rescan the run.
const CREDENTIAL_URL_PATTERN =
  /\b(?<=(?<![A-Za-z0-9._%+-])[.%+-]*)[A-Za-z0-9._%+-]+:[A-Za-z0-9._%+-]+@(?=[^/\s]+)/g
// An env-style prefix such as NOTION_ in NOTION_TOKEN, where \b alone never matches the key word.
const SECRET_KEY = String.raw`(?:[A-Za-z0-9_]+_)?(?:token|access[_-]?token|refresh[_-]?token|api[_-]?key|client[_-]?secret|secret|password|account[_-]?key|access[_-]?key|private[_-]?key)`
const SECRET_KEY_END = String.raw`(?:\\?["'])?\s*[:=]`
// An escaped quote never carries a value past the next assignment, which keeps its own redaction.
const NEXT_SECRET = String.raw`[\s,;&{]{0,8}\\?["']?\b${SECRET_KEY}${SECRET_KEY_END}`
const BEFORE_NEXT_SECRET = String.raw`(?!${NEXT_SECRET})`
const BEFORE_NEXT_QUOTED_SECRET = String.raw`(?!${NEXT_SECRET}[ \t]*")`
// Unclosed quotes cut at EOL/EOF still redact through line end without eating the newline.
const QUOTED_VALUE_END = String.raw`(?=\r|\n|$)`
const NEXT_LABEL = String.raw`${NEXT_LINE}${SECRET_KEY}[ \t]*[:=]\s*(?=[^\s=,;&])`
const NEXT_QUOTED_LABEL = String.raw`${NEXT_LINE}(?<quote>\\?["'])${SECRET_KEY}\k<quote>[ \t]*[:=]\s*(?=[^\s=,;&])`
// Let an independent label match on its own. Keep a wrapped JSON key intact for the next pass.
const SECRET_ASSIGNMENT_PATTERN = new RegExp(
  String.raw`(\b(${SECRET_KEY})${SECRET_KEY_END})(?!${NEXT_DIAGNOSTIC}|${NEXT_LABEL})` +
    String.raw`(?:(${NEXT_LINE}[a-z_]\w*[ \t]*=)[ \t]*[^\s=].*|(${NEXT_QUOTED_LABEL})?` +
    String.raw`\s*(?:\\"(?:${BEFORE_NEXT_SECRET}(?:\\[^"\r\n]|[^"\\\r\n]))*(?:\\"|\\?${QUOTED_VALUE_END}|(?=${NEXT_SECRET}))|"(?:${BEFORE_NEXT_QUOTED_SECRET}(?:\\.|[^"\\\r\n]))*"|"(?:${BEFORE_NEXT_SECRET}(?:\\.|[^"\\\r\n]))*(?:\\?${QUOTED_VALUE_END}|(?=${NEXT_SECRET}))|'[^'\r\n]*(?:'|${QUOTED_VALUE_END})|(?:Bearer[ \t]+)?[^&\s,;]+))`,
  'gi'
)

// Quoted paths retain spaces; unquoted paths outside stack frames stop at whitespace to preserve prose.
const PATH_PATTERNS = [
  // Redact file:// URLs before generic path rules; quoted first so spaces stay intact.
  /(["'`])file:\/\/(?:(?!\1)[^<>\n\r])+\1/gi,
  /\bfile:\/\/[^\s"'`<>)]+/gi,
  new RegExp(QUOTED_FORWARD_SLASH_WSL_PATH_SOURCE, 'gi'),
  new RegExp(UNQUOTED_FORWARD_SLASH_WSL_PATH_SOURCE, 'gi'),
  /(["'`])\/[A-Za-z0-9._-]+\/(?:(?!\1)[^<>\n\r])+\1/g,
  /(["'`])[A-Za-z]:\\(?:(?!\1)[^<>\n\r])+\1/gi,
  /(["'`])\\\\[^\\\s"'`<>\n\r)]+\\(?:(?!\1)[^<>\n\r])+\1/gi,
  // A path cut at an escaped space keeps that backslash, which marks its rest for the later rules.
  /(?<![A-Za-z0-9./])\/[A-Za-z0-9._-]+\/(?:\\ |[^\s"'`<>)]*(?<!\\(?= )))/g,
  /(?<![A-Za-z0-9])[A-Za-z]:\\(?:\\ |[^\s"'`<>\n\r)]*)/gi,
  /\\\\[^\\\s"'`<>\n\r)]+\\(?:\\ |[^\s"'`<>\n\r)]*)/gi,
  /%(?:USERPROFILE|APPDATA|LOCALAPPDATA|HOMEDRIVE|HOMEPATH)%[^\s"'`<>)]*/gi
]

// `C:/` and `~` paths, also when a rule above already took the part after `C:` or `~`.
// A dot folder such as `~/.codex` names no user, and failure messages point to it.
const HOME_OR_DRIVE = String.raw`(?:(?<![A-Za-z0-9._/+~-])~(?:[\\/](?!\.)|\[redacted-path)|(?<![A-Za-z0-9])[A-Z]:(?:\/|\[redacted-path))`
// Run last: a path that took a secret's key first would leave its value in plain text.
const LATE_PATH_PATTERNS = [
  new RegExp(String.raw`(["'\x60])${HOME_OR_DRIVE}(?:(?!\1)[^<>\n\r])+\1`, 'gi'),
  new RegExp(String.raw`${HOME_OR_DRIVE}(?:\\ |[^\s"'\x60<>)])+`, 'gi'),
  /\[redacted-path\](?:\\ [^\s"'`<>)]*)+/g
]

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

/** `value` with tokens, keys, credentialed URLs and `password=`-style assignments redacted, and
 *  nothing else touched. */
export function redactSecretLike(value: string): string {
  let redacted = value
  for (const pattern of PRIVATE_KEY_PATTERNS) {
    redacted = redacted.replace(pattern, '[redacted-secret]')
  }
  redacted = redacted.replace(CREDENTIAL_URL_PATTERN, '[redacted-credential]@')
  redacted = redacted.replace(
    SECRET_ASSIGNMENT_PATTERN,
    (_match, label: string, key: string, env: string | undefined, quoted: string | undefined) => {
      const next = quoted ?? (env && env === env.toUpperCase() ? env : undefined)
      return next ? `${label}${next}[redacted]` : `${key}=[redacted]`
    }
  )
  // After assignments and Bearer values, which a marker inside would cut short.
  redacted = replaceSecretKeys(
    redacted.replace(BEARER_PATTERN, '[redacted-secret]'),
    () => '[redacted-secret]'
  )
  for (const pattern of SECRET_PATTERNS) {
    redacted = redacted.replace(pattern, '[redacted-secret]')
  }
  return redacted
}

export function sanitizeCrashReportString(
  value: string,
  maxLength = MAX_STRING_DETAIL_LENGTH
): string {
  let sanitized = value
  // Also before the path rules, which would take the BEGIN marker of a key that directly follows a path.
  for (const pattern of PRIVATE_KEY_PATTERNS) {
    sanitized = sanitized.replace(pattern, '[redacted-secret]')
  }
  sanitized = redactStackFramePaths(sanitized, '[redacted-path]')
  for (const pattern of PATH_PATTERNS) {
    sanitized = sanitized.replace(pattern, '[redacted-path]')
  }
  sanitized = redactSecretLike(sanitized)
  for (const pattern of LATE_PATH_PATTERNS) {
    sanitized = sanitized.replace(pattern, '[redacted-path]')
  }
  return sanitized.length > maxLength
    ? `${sliceAtCodeUnitLimit(sanitized, maxLength)}...`
    : sanitized
}

export function sanitizeCrashReportDetails(
  details: Record<string, unknown>
): Record<string, CrashReportDetailValue> {
  const sanitized: Record<string, CrashReportDetailValue> = {}
  for (const [key, value] of Object.entries(details)) {
    if (typeof value === 'string') {
      const normalizedKey = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      if (/(?:^|_)path$/i.test(normalizedKey)) {
        sanitized[key] = '[redacted-path]'
      } else {
        const maxLength =
          /(?:^|_)(?:stack|component_stack|error_stack|minidump_check_message)$/i.test(
            normalizedKey
          )
            ? MAX_STACK_DETAIL_LENGTH
            : MAX_STRING_DETAIL_LENGTH
        sanitized[key] = sanitizeCrashReportString(value, maxLength)
      }
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      sanitized[key] = value
    } else if (typeof value === 'boolean' || value === null) {
      sanitized[key] = value
    }
  }
  return sanitized
}

export function sanitizeCrashReportBreadcrumbs(
  breadcrumbs: CrashReportBreadcrumbInput[] | undefined
): CrashReportBreadcrumb[] | undefined {
  if (!breadcrumbs || breadcrumbs.length === 0) {
    return undefined
  }

  const sanitized = breadcrumbs
    .slice(-MAX_BREADCRUMBS)
    .map((breadcrumb): CrashReportBreadcrumb | null => {
      if (!breadcrumb.name.trim() || !breadcrumb.createdAt.trim()) {
        return null
      }
      const data = breadcrumb.data ? sanitizeCrashReportDetails(breadcrumb.data) : {}
      const origin = breadcrumb.origin
        ? sliceAtCodeUnitLimit(sanitizeCrashReportString(breadcrumb.origin), 80)
        : ''
      return {
        createdAt: sanitizeCrashReportString(breadcrumb.createdAt),
        name: sliceAtCodeUnitLimit(
          sanitizeCrashReportString(breadcrumb.name),
          MAX_BREADCRUMB_NAME_LENGTH
        ),
        ...(Object.keys(data).length > 0 ? { data } : {}),
        ...(origin ? { origin } : {})
      }
    })
    .filter((breadcrumb): breadcrumb is CrashReportBreadcrumb => breadcrumb !== null)

  return sanitized.length > 0 ? sanitized : undefined
}
