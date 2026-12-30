import type {
  CrashReportBreadcrumb,
  CrashReportBreadcrumbInput,
  CrashReportDetailValue
} from './crash-reporting'
import {
  QUOTED_FORWARD_SLASH_WSL_PATH_SOURCE,
  redactStackFramePaths,
  SPACED_PROFILE_PATH_SOURCE,
  UNQUOTED_FORWARD_SLASH_WSL_PATH_SOURCE
} from '../observability/server-path-redaction'
import {
  NEXT_DIAGNOSTIC,
  QUOTED_LINE_VALUE,
  wrappedValueStart
} from '../observability/credential-assignment-redaction'
import { replaceSecretKeys } from '../observability/secret-key-shapes'
import { sliceAtCodeUnitLimit } from '../text/surrogate-safe-text-slice'
import {
  BEARER_PATTERN,
  CREDENTIAL_URL_PATTERN,
  PRIVATE_KEY_PATTERNS,
  SECRET_KEY,
  SECRET_PATTERNS
} from './secret-patterns'

const MAX_STRING_DETAIL_LENGTH = 240
const MAX_STACK_DETAIL_LENGTH = 4_000
const MAX_BREADCRUMB_NAME_LENGTH = 80
const MAX_BREADCRUMBS = 30

const SECRET_KEY_END = String.raw`(?:\\?["'])?\s*[:=]`
// An escaped quote never carries a value past the next assignment, which keeps its own redaction.
const NEXT_SECRET = String.raw`[\s,;&{]{0,8}\\?["']?\b${SECRET_KEY}${SECRET_KEY_END}`
const BEFORE_NEXT_SECRET = String.raw`(?!${NEXT_SECRET})`
const BEFORE_NEXT_QUOTED_SECRET = String.raw`(?!${NEXT_SECRET}[ \t]*")`
// Unclosed quotes cut at EOL/EOF still redact through line end without eating the newline.
const QUOTED_VALUE_END = String.raw`(?=\r|\n|$)`
const NEXT_LABEL = new RegExp(String.raw`^${SECRET_KEY}[ \t]*[:=]`, 'i')
const independentSecretLabel = (label: string) => NEXT_LABEL.test(label)
const SECRET_LABEL = new RegExp(
  String.raw`\b(?:(${SECRET_KEY})${SECRET_KEY_END}(?!${NEXT_DIAGNOSTIC})|authorization${SECRET_KEY_END}(?=\s*(?:Basic|Bearer|Token)[ \t]+))\s*`,
  'gi'
)
const SECRET_VALUE = new RegExp(
  String.raw`(?:${QUOTED_LINE_VALUE}|\\"(?:${BEFORE_NEXT_SECRET}(?:\\[^"\r\n]|[^"\\\r\n]))*(?:\\"|\\?${QUOTED_VALUE_END}|(?=${NEXT_SECRET}))|"(?:${BEFORE_NEXT_QUOTED_SECRET}(?:\\.|[^"\\\r\n]))*"|"(?:${BEFORE_NEXT_SECRET}(?:\\.|[^"\\\r\n]))*(?:\\?${QUOTED_VALUE_END}|(?=${NEXT_SECRET}))|'[^'\r\n]*(?:'|${QUOTED_VALUE_END})|(?!${NEXT_SECRET}\s*[^=,;&\s])[^&\s,;]+)`,
  'iy'
)

// Steps aside after a quote, where the quoted rules take the whole path with its spaces.
const SPACED_PROFILE_PATH = new RegExp(String.raw`(?<!["'\x60])${SPACED_PROFILE_PATH_SOURCE}`, 'gu')
// A path that took a secret's key is left to the generic rules, which keep the key for redactSecretLike.
const SECRET_KEY_IN_PATH = new RegExp(String.raw`\b(?:${SECRET_KEY}(?:[:=]|\\?$)|Bearer$)`, 'i')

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
  SPACED_PROFILE_PATH,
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

function redactSecretAssignments(input: string): string {
  const parts: string[] = []
  let copiedThrough = 0
  SECRET_LABEL.lastIndex = 0
  for (let match = SECRET_LABEL.exec(input); match; match = SECRET_LABEL.exec(input)) {
    const start = SECRET_LABEL.lastIndex
    const valueStart = wrappedValueStart(input, start, independentSecretLabel)
    if (valueStart === undefined) {
      continue
    }
    SECRET_VALUE.lastIndex = valueStart
    if (!SECRET_VALUE.test(input)) {
      continue
    }
    const next = input.slice(start, valueStart)
    const keep =
      /[\r\n\u2028\u2029]/.test(match[0]) &&
      /^(?:[A-Z_][A-Z0-9_]*[ \t]*=|\\?["'][\w-]+\\?["'][ \t]*[:=])[ \t]*$/.test(next)
    parts.push(
      input.slice(copiedThrough, match.index),
      !match[1] ? match[0] : keep ? input.slice(match.index, valueStart) : `${match[1]}=`,
      match[1] ? '[redacted]' : '[redacted-secret]'
    )
    copiedThrough = SECRET_VALUE.lastIndex
    SECRET_LABEL.lastIndex = copiedThrough
  }
  parts.push(input.slice(copiedThrough))
  return parts.join('')
}

/** `value` with tokens, keys, credentialed URLs and `password=`-style assignments redacted, and
 *  nothing else touched. */
export function redactSecretLike(value: string): string {
  let redacted = value
  for (const pattern of PRIVATE_KEY_PATTERNS) {
    redacted = redacted.replace(pattern, '[redacted-secret]')
  }
  redacted = redacted.replace(CREDENTIAL_URL_PATTERN, '[redacted-credential]@')
  redacted = redactSecretAssignments(redacted)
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
    sanitized = sanitized.replace(pattern, (path) =>
      pattern === SPACED_PROFILE_PATH && SECRET_KEY_IN_PATH.test(path) ? path : '[redacted-path]'
    )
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
