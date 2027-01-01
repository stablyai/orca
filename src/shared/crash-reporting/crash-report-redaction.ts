import type { CrashReportDetailValue } from './crash-reporting'
import {
  endsInPendingLabel,
  LOWERCASE_PROFILE_NAME_SOURCE,
  QUOTED_FORWARD_SLASH_WSL_PATH_SOURCE,
  redactStackFramePaths,
  SPACED_PROFILE_PATH_SOURCE,
  UNQUOTED_FORWARD_SLASH_WSL_PATH_SOURCE
} from '../observability/server-path-redaction'
import {
  AUTH_SCHEME,
  HORIZONTAL_SPACE,
  NEXT_DIAGNOSTIC,
  quotedCredentialSpan,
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

const SECRET_KEY_END = String.raw`(?:\\?["'])?\s*[:=]`
const NEXT_SECRET = String.raw`[\s,;&{]{0,8}\\?["']?\b${SECRET_KEY}${SECRET_KEY_END}`
const SECRET_NAME = new RegExp(`^${SECRET_KEY}$`, 'i')
const protectsName = (name: string) => SECRET_NAME.test(name)
const independentSecretLabel = (label: string, name: string) =>
  /^\w/.test(label) && protectsName(name)
const SECRET_LABEL = new RegExp(
  String.raw`\b(?:(${SECRET_KEY})${SECRET_KEY_END}(?!${NEXT_DIAGNOSTIC})|authorization${SECRET_KEY_END}(?=\s*${AUTH_SCHEME}\s))\s*`,
  'gi'
)
const BARE_SECRET_VALUE = new RegExp(String.raw`(?!${NEXT_SECRET}\s*[^=,;&\s])[^&\s,;]+`, 'iy')

const CJK_LABEL_QUOTE = String.raw`(?:\\?["']|[\u201d\u2019\u300d\u300f])?`
const CJK_KEY_END = String.raw`${CJK_LABEL_QUOTE}(?:\s*[:=\uff1a\uff1d])+`
// Fullwidth punctuation ends a value only before CJK text, a space or the end; a password may hold it.
const CJK_VALUE_END = String.raw`[\uff0c\u3002\uff1b\u3001\uff01\uff1f\u2026\uff08\uff09\u201d\u2019\u300d\u300f](?:[\s\u3040-\u9fff\uac00-\ud7a3]|$)`
// A short number after the ja or ko word for token is a usage count, not a credential.
const CJK_TOKEN_COUNT = String.raw`\s*\d{1,5}(?:[\s,;\u3040-\u9fff\uac00-\ud7a3]|${CJK_VALUE_END}|$)`
// Orca's own zh, zh-Hant, ja and ko words for password, passphrase and token, and the Chinese ones for key.
const CJK_SECRET_WORD = String.raw`(?:\u5bc6[\u7801\u78bc\u94a5\u9470]|\u91d1\u9470|\u53e3\u4ee4|\u4ee4\u724c|\u6b0a\u6756|\u30d1\u30b9(?:\u30ef\u30fc\u30c9|\u30d5\u30ec\u30fc\u30ba)|\ube44\ubc00\ubc88\ud638|\uc554\ud638(?:\s?\ubb38\uad6c)?|(?:\u30c8\u30fc\u30af\u30f3|\ud1a0\ud070)(?!${CJK_KEY_END}${CJK_TOKEN_COUNT}))`
// Input methods type a fullwidth colon or equals sign, also after an English key.
const CJK_SECRET_KEY = String.raw`(?:${CJK_SECRET_WORD}|\b${SECRET_KEY}(?=${CJK_LABEL_QUOTE}\s*[\uff1a\uff1d]))`
const CJK_SECRET_LABEL = new RegExp(
  String.raw`(${CJK_SECRET_KEY})${CJK_KEY_END}(?!${NEXT_DIAGNOSTIC})\s*`,
  'gi'
)
// Stands in for an English label that a path took with it, until the last pass. To the rules in between,
// this private-use character reads like the bracket before it.
const LABEL_AFTER_PATH = '\ue000'
const CJK_SECRET_VALUE = new RegExp(
  String.raw`\u201c[^\r\n\u201d]*\u201d?|\u2018[^\r\n\u2019]*\u2019?|\u300c[^\r\n\u300d]*\u300d?|\u300e[^\r\n\u300f]*\u300f?|(?:(?!${CJK_SECRET_KEY}${CJK_KEY_END}|${CJK_VALUE_END})[^&\s,;${LABEL_AFTER_PATH}])+`,
  'iy'
)
const CJK_LABEL_AT_PATH_END = new RegExp(
  String.raw`${CJK_SECRET_KEY}${CJK_KEY_END}(?:([\u201c\u2018\u300c\u300e])(?:(?<=\u201c)[^\u201c\u201d]*|(?<=\u2018)[^\u2018\u2019]*|(?<=\u300c)[^\u300c\u300d]*|(?<=\u300e)[^\u300e\u300f]*))?$`,
  'i'
)

function secretValueEnd(input: string, start: number, bareValue: RegExp): number | undefined {
  const quoted = quotedCredentialSpan(input, start, protectsName)
  if (quoted) {
    return quoted.end
  }
  bareValue.lastIndex = start
  return bareValue.test(input) ? bareValue.lastIndex : undefined
}

// Steps aside after a quote, where the quoted rules take the whole path with its spaces.
const SPACED_PROFILE_PATH = new RegExp(String.raw`(?<!["'\x60])${SPACED_PROFILE_PATH_SOURCE}`, 'gu')
// A path that took a secret's key is left to the generic rules, which keep the key for redactSecretLike.
const SECRET_KEY_IN_PATH = new RegExp(String.raw`\b(?:${SECRET_KEY}(?:[:=]|\\?$)|Bearer$)`, 'i')
// A profile name with a lowercase word is only marked at first. The name and the rest of its path go
// after all other rules, so those find the same labels and values as without this rule.
const LOWERCASE_PROFILE_NAME = new RegExp(
  String.raw`(?<!["'\x60])${LOWERCASE_PROFILE_NAME_SOURCE}`,
  'gu'
)
// Such a path glued to another profile path is the separator that keeps the other name whole.
const SPACED_PROFILE_BEFORE = new RegExp(`${SPACED_PROFILE_PATH_SOURCE}$`, 'u')
const PROFILE_MARKER = '[redacted-path-name]'
const MARKED_PROFILE_PATH =
  /\[redacted-path-name\](?:(?: [^\s\\/]+?){1,3}(?=[\\/[])(?:\\ |[^\s"'`<>)])*)?/g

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

// The label's own quote and colon are still there when they stood after a quoted path.
const LABEL_LEFT_AT_END = new RegExp(`${LABEL_AFTER_PATH}["'\x60]?[:=]?$`)
const LABEL_AT_PATH_END = new RegExp(
  String.raw`\b(?:${SECRET_KEY}|authorization|bearer)(?:\\?["'\x60])?[:=]?\\?$`,
  'i'
)
const SAME_LINE_KEY_END = String.raw`(?:\\?["'\x60])?${HORIZONTAL_SPACE}[:=]`
const SAME_LINE_SCHEME = String.raw`(?=${HORIZONTAL_SPACE}${AUTH_SCHEME}(?!\S)${HORIZONTAL_SPACE}\S)`
const BEARER_TOKEN = String.raw`(?=${HORIZONTAL_SPACE}[A-Za-z0-9._~+/-]{20})`
// A value must start on the same line. A backslash and a space there are more of the path.
const LABEL_WITH_VALUE = new RegExp(
  String.raw`(?:${SECRET_KEY}${SAME_LINE_KEY_END}|authorization${SAME_LINE_KEY_END}${SAME_LINE_SCHEME}|bearer${BEARER_TOKEN})${HORIZONTAL_SPACE}(?!\\ )[^\s,;&]`,
  'iy'
)
const VALUE_AFTER_PATH = new RegExp(
  String.raw`(?<=\[redacted(?:-path|-secret)?\])${LABEL_AFTER_PATH}(?:["'\x60]?${HORIZONTAL_SPACE}[:=])?${HORIZONTAL_SPACE}`,
  'g'
)

/** A path that ran into a secret's label leaves a fixed label behind, never text from the path, so the
 *  value after it is still found. */
function redactPath(path: string, ...args: (string | number)[]): string {
  const input = String(args.at(-1))
  const offset = Number(args.at(-2))
  const label = LABEL_AT_PATH_END.exec(path)
  LABEL_WITH_VALUE.lastIndex = offset + (label?.index ?? 0)
  const rest = input.slice(offset + path.length)
  // Before a backslash the path goes on, and a later rule needs the marker next to it.
  const pathGoesOn = rest.startsWith('\\')
  const marker =
    !pathGoesOn && (LABEL_LEFT_AT_END.test(path) || (label && LABEL_WITH_VALUE.test(input)))
      ? LABEL_AFTER_PATH
      : ''

  const colon = /^(?:\s*[:=\uff1a\uff1d])?/.exec(rest)?.[0] ?? ''
  const cjkLabel = pathGoesOn ? null : CJK_LABEL_AT_PATH_END.exec(path + colon)
  if (!cjkLabel) {
    return `[redacted-path]${marker}`
  }
  // An open CJK quote keeps both, in case a value before the path takes the label with it.
  return `[redacted-path]password\uff1a${cjkLabel[1] ? cjkLabel[1] + marker : ''}`
}

/** Runs on text the other rules have cleaned, so it can only hide more than they do. */
function redactSecretsAfterPaths(input: string): string {
  const parts: string[] = []
  let copiedThrough = 0
  for (const match of input.matchAll(VALUE_AFTER_PATH)) {
    if (match.index < copiedThrough) {
      continue
    }
    const start = match.index + match[0].length
    const valueStart = wrappedValueStart(input, start, independentSecretLabel, false) ?? start
    const end = secretValueEnd(input, valueStart, CJK_SECRET_VALUE) ?? valueStart
    parts.push(input.slice(copiedThrough, match.index), ',password=[redacted]')
    // Also take what is glued to a closing quote.
    CJK_SECRET_VALUE.lastIndex = end
    copiedThrough = CJK_SECRET_VALUE.test(input) ? CJK_SECRET_VALUE.lastIndex : end
  }
  parts.push(input.slice(copiedThrough))
  return parts.join('')
}

function redactSecretAssignments(
  input: string,
  secretLabel = SECRET_LABEL,
  bareValue = BARE_SECRET_VALUE
): string {
  const parts: string[] = []
  let copiedThrough = 0
  secretLabel.lastIndex = 0
  for (let match = secretLabel.exec(input); match; match = secretLabel.exec(input)) {
    const start = secretLabel.lastIndex
    const valueStart = wrappedValueStart(input, start, independentSecretLabel, !match[1])
    if (valueStart === undefined) {
      continue
    }
    const end = secretValueEnd(input, valueStart, bareValue)
    if (end === undefined) {
      // Every label already scanned leads to the same rejected value.
      secretLabel.lastIndex = valueStart
      continue
    }
    const next = input.slice(start, valueStart)
    const keep =
      /[\r\n\u2028\u2029]/.test(match[0]) &&
      /^(?:[A-Z_][A-Z0-9_]*[ \t]*=|\\?["'][\w-]+\\?["'][ \t]*[:=])[ \t]*$/.test(next)
    parts.push(
      input.slice(copiedThrough, match.index),
      !match[1] ? match[0] : keep ? input.slice(match.index, valueStart) : `${match[1]}=`,
      match[1] ? '[redacted]' : '[redacted-secret]',
      LABEL_LEFT_AT_END.test(input.slice(valueStart, end)) ? LABEL_AFTER_PATH : ''
    )
    copiedThrough = end
    secretLabel.lastIndex = end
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
  // A marker already in the text would be taken for ours.
  let sanitized = value.replaceAll(LABEL_AFTER_PATH, '\ufffd')
  // Also before the path rules, which would take the BEGIN marker of a key that directly follows a path.
  for (const pattern of PRIVATE_KEY_PATTERNS) {
    sanitized = sanitized.replace(pattern, '[redacted-secret]')
  }
  sanitized = redactStackFramePaths(sanitized, '[redacted-path]')
  sanitized = sanitized.replace(LOWERCASE_PROFILE_NAME, (name, _separator, words, at, text) =>
    SPACED_PROFILE_BEFORE.test(text.slice(Math.max(0, at - 200), at + 1))
      ? name
      : `${PROFILE_MARKER}${words}`
  )
  for (const pattern of PATH_PATTERNS) {
    sanitized = sanitized.replace(pattern, (path, ...args) =>
      pattern === SPACED_PROFILE_PATH && SECRET_KEY_IN_PATH.test(path)
        ? path
        : redactPath(path, ...args)
    )
  }
  sanitized = redactSecretLike(sanitized)
  for (const pattern of LATE_PATH_PATTERNS) {
    sanitized = sanitized.replace(pattern, redactPath)
  }
  // After the rules above, so it can only hide more than they do, and only in crash reports.
  sanitized = redactSecretAssignments(sanitized, CJK_SECRET_LABEL, CJK_SECRET_VALUE)
  // Last secret rule: a value taken here could include a CJK label, and the pass above would miss the value after it.
  sanitized = redactSecretsAfterPaths(sanitized)
  // After the secret rules, so a path can't take a label from them.
  sanitized = sanitized.replace(MARKED_PROFILE_PATH, (path, at, text) =>
    endsInPendingLabel(path, text.slice(at + path.length))
      ? path.replaceAll(PROFILE_MARKER, '[redacted-path]')
      : '[redacted-path]'
  )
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
