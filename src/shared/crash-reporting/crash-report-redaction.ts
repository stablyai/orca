import type {
  CrashReportBreadcrumb,
  CrashReportBreadcrumbInput,
  CrashReportDetailValue
} from './crash-reporting'
import {
  FILE_URL_PATH_SOURCE,
  QUOTED_FORWARD_SLASH_WSL_PATH_SOURCE,
  UNQUOTED_FORWARD_SLASH_WSL_PATH_SOURCE
} from '../observability/server-path-redaction'
import { sliceAtCodeUnitLimit } from '../text/surrogate-safe-text-slice'

const MAX_STRING_DETAIL_LENGTH = 240
const MAX_STACK_DETAIL_LENGTH = 4_000
const MAX_BREADCRUMB_NAME_LENGTH = 80
const MAX_BREADCRUMBS = 30

const SECRET_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bxox[baprse]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g
]
const CREDENTIAL_URL_PATTERN = /\b[A-Za-z0-9._%+-]+:[A-Za-z0-9._%+-]+@(?=[^/\s]+)/g
// An env-style prefix such as NOTION_ in NOTION_TOKEN, where \b alone never matches the key word.
const SECRET_KEY = String.raw`(?:[A-Za-z0-9_]+_)?(?:token|access[_-]?token|refresh[_-]?token|api[_-]?key|client[_-]?secret|secret|password|account[_-]?key|access[_-]?key|private[_-]?key)`
const SECRET_KEY_END = String.raw`(?:\\?["'])?\s*[:=]`
// An escaped quote never carries a value past the next assignment, which keeps its own redaction.
const BEFORE_NEXT_SECRET = String.raw`(?![\s,;&{]{0,8}\\?["']?\b${SECRET_KEY}${SECRET_KEY_END})`
const SECRET_ASSIGNMENT_PATTERN = new RegExp(
  String.raw`\b(${SECRET_KEY})${SECRET_KEY_END}\s*(?:\\"(?:${BEFORE_NEXT_SECRET}(?:\\[^"]|[^"\\\r\n]))*\\"|"(?:${BEFORE_NEXT_SECRET}(?:\\.|[^"\\\r\n]))*"|"[^"\r\n]*"|'[^'\r\n]*'|[^&\s,;]+)`,
  'gi'
)

const FILE_URL_PATTERN = new RegExp(FILE_URL_PATH_SOURCE, 'gi')
// Packaged renderer frames (macOS bundle, Linux AppImage /tmp/.mount_*, Windows install dir) keep
// their in-bundle path so stacks stay readable; only the install prefix is user data.
const ORCA_BUNDLE_DIR_PATTERN = /\/app\.asar(?:\.unpacked)?\/out\//
// Only a bare script path with an optional line:column; a query or hash can carry user data.
const ORCA_BUNDLE_PATH_PATTERN = new RegExp(
  `^${ORCA_BUNDLE_DIR_PATTERN.source}[A-Za-z0-9._/-]+(?::\\d+){0,2}$`
)

function redactFileUrl(fileUrl: string): string {
  const bundleDirIndex = fileUrl.search(ORCA_BUNDLE_DIR_PATTERN)
  const bundlePath = bundleDirIndex === -1 ? '' : fileUrl.slice(bundleDirIndex)
  // Dropping the leading slash keeps the bare POSIX path rule off the kept in-bundle path.
  return ORCA_BUNDLE_PATH_PATTERN.test(bundlePath)
    ? `[redacted-path]${bundlePath.slice(1)}`
    : '[redacted-path]'
}

// Quoted paths retain spaces; unquoted paths stop at whitespace to preserve prose.
const PATH_PATTERNS = [
  new RegExp(QUOTED_FORWARD_SLASH_WSL_PATH_SOURCE, 'gi'),
  new RegExp(UNQUOTED_FORWARD_SLASH_WSL_PATH_SOURCE, 'gi'),
  /(["'`])\/[A-Za-z0-9._-]+\/(?:(?!\1)[^<>\n\r])+\1/g,
  /(["'`])[A-Za-z]:\\(?:(?!\1)[^<>\n\r])+\1/gi,
  /(["'`])\\\\[^\\\s"'`<>\n\r)]+\\(?:(?!\1)[^<>\n\r])+\1/gi,
  /(?<![A-Za-z0-9./])\/[A-Za-z0-9._-]+\/(?:\\ |[^\s"'`<>)]*)/g,
  /(?<![A-Za-z0-9])[A-Za-z]:\\(?:\\ |[^\s"'`<>\n\r)]*)/gi,
  /\\\\[^\\\s"'`<>\n\r)]+\\(?:\\ |[^\s"'`<>\n\r)]*)/gi,
  /%(?:USERPROFILE|APPDATA|LOCALAPPDATA|HOMEDRIVE|HOMEPATH)%[^\s"'`<>)]*/gi
]

/** Whether text holds a token, key or credentialed URL these patterns would redact. */
export function containsSecretLike(value: string): boolean {
  return [...SECRET_PATTERNS, CREDENTIAL_URL_PATTERN].some((pattern) =>
    new RegExp(pattern.source, pattern.flags.replace('g', '')).test(value)
  )
}

/** `value` with tokens, keys, credentialed URLs and `password=`-style assignments redacted, and
 *  nothing else touched. */
export function redactSecretLike(value: string): string {
  let redacted = value.replace(CREDENTIAL_URL_PATTERN, '[redacted-credential]@')
  redacted = redacted.replace(
    SECRET_ASSIGNMENT_PATTERN,
    (_match, key: string) => `${key}=[redacted]`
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
  let sanitized = value.replace(FILE_URL_PATTERN, redactFileUrl)
  for (const pattern of PATH_PATTERNS) {
    sanitized = sanitized.replace(pattern, '[redacted-path]')
  }
  sanitized = sanitized.replace(CREDENTIAL_URL_PATTERN, '[redacted-credential]@')
  sanitized = sanitized.replace(SECRET_ASSIGNMENT_PATTERN, (_match, key: string) => {
    return `${key}=[redacted]`
  })
  for (const pattern of SECRET_PATTERNS) {
    sanitized = sanitized.replace(pattern, '[redacted-secret]')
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
