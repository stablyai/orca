import { bearerValueAfterEncodedSpace } from '../observability/redactor'
import { ESCAPE, replaceSecretKeys, type SecretKeyKind } from '../observability/secret-key-shapes'

// Takes keys and login tokens out of posts this computer sends to a chat app itself. Mirror of the
// token rules Orca Cloud applies to the posts it sends; a guard against accidents, not a boundary.
// Whole, or cut off before its end: then its lines, real or written-out breaks, up to a blank line.
const PRIVATE_KEY =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----(?:(?:(?!-----BEGIN )[\s\S]){1,16384}?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|(?:[ \t]*(?:\r?\n|(?:\\r)?\\n)[ \t>]*[A-Za-z0-9+/=]{16,})+(?:[ \t]*(?:\r?\n|(?:\\r)?\\n)[ \t>]*[A-Za-z0-9+/=]{1,15}(?=[ \t]*(?:["'\u2026\\]|\.{3}|$|\r?\n[ \t>]*(?:[\r\n]|$|\x60{3}))))?)/g
// A key is `orcawh_` and 43 ASCII characters. Whole, it ends before non-ASCII prose, unless a fullwidth
// `?name=` follows. Otherwise the URL runs to its last ASCII character, so no part of a broken key stays.
const WEBHOOK_URL =
  /(?:https?(?::|%3[Aa])(?:\/|\\\/|%2[Ff])(?:\/|\\\/|%2[Ff])[A-Za-z0-9.-]+(?::\d+)?)?(?:\/|\\\/|%2[Ff])hooks(?:\/|\\\/|%2[Ff])wh_[A-Za-z0-9]{16}(?:\/|\\\/|%2[Ff])(?:orcawh_[\w-]{43}(?=[.,;:!]*(?![\uFF03\uFF06\uFF1F][\p{L}\p{N}_.-]+[=\uFF1D])\P{ASCII})|[^\s"\x27<>|()[\]{}\x60*]*(?=\p{ASCII})[^\s"\x27<>|()[\]{}\x60*.,;:!?])/gu
// As the cloud's: each character as written, Markdown-escaped, percent-encoded or JSON-escaped.
const WEBHOOK_KEY =
  /(?:o|(?:%|\\u00)6[Ff])(?:r|(?:%|\\u00)72)(?:c|(?:%|\\u00)63)(?:a|(?:%|\\u00)61)(?:w|(?:%|\\u00)77)(?:h|(?:%|\\u00)68)(?:_|\\_|(?:%|\\u00)5[Ff])(?:[\w-]|\\[_-]|(?:%|\\u00)(?:3\d|[46][1-9A-Fa-f]|[57][0-9Aa]|5[Ff]|2[Dd]))+/g
// Taken out only with a digit in them, so worded placeholders and names stay. A GitLab token also
// goes with mixed case alone, as in the log redactor: at 20 characters, some have no digit.
const KEYS: readonly [RegExp, string][] = [
  [
    /(?<![A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9]{36,}|ghs_\d{1,12}_eyJ[\w-]{10,200}\.[\w-]{10,}\.[\w-]{10,}(?<!_)|github_pat_[A-Za-z0-9_]{21,}[A-Za-z0-9])(?![A-Za-z0-9])/g,
    '[GitHub token removed]'
  ],
  [
    /(?<![A-Za-z0-9-])glpat-(?:[A-Za-z0-9_-]{19,}[A-Za-z0-9]|[A-Za-z0-9_-]{20})(?:\.[A-Za-z0-9]{2}\.[A-Za-z0-9]{7,})?(?![A-Za-z0-9])/g,
    '[login token removed]'
  ],
  [
    /(?<![A-Za-z0-9-])(?:xoxe\.xox[abprs]|xox[abprse]|xapp)-[A-Za-z0-9-]{19,}[A-Za-z0-9](?![A-Za-z0-9])/g,
    '[Slack token removed]'
  ],
  [
    /(?<![A-Za-z0-9-])sk-(?:(?:ant|proj|svcacct|admin)-[A-Za-z0-9_-]{19,}[A-Za-z0-9]|[A-Za-z0-9]{32,})(?![A-Za-z0-9])/g,
    '[API key removed]'
  ]
]
// Also with text joined on, such as `_backup`, which the shared list leaves.
const XAI_OR_LINEAR_KEY = /(?<![A-Za-z0-9])(?:xai-|lin_api_)[A-Za-z0-9]{40,}/g
// A JWT anywhere in its run of characters. The lookahead checks a run once, so long runs stay linear.
const JWT =
  /(?<![\w-])(?=[\w-]+\.[\w-]{10,}\.[\w-]{10,}(?<!_))([\w-]*?)eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}(?<!_)/g
// Long and with a digit, so words after "Bearer" stay. Emphasis around it keeps its closing mark.
const BEARER =
  /(?<![A-Za-z0-9])([_~]{0,2})(Bearer[ \t]+)(?=[A-Za-z._~+/=-]*\d)(?:[\w.~+/=-]{19,}[\w~+/=-](?=\1(?![\w.~+/=-]))|[\w.~+/=-]{19,}[\w~+/=-])/gi
// Directly after an escape such as `\n` or `%22`, whose last character reads as part of the word.
const BEARER_AFTER_ESCAPE = new RegExp(
  String.raw`(Bearer(?<=${ESCAPE}Bearer)[ \t]+)(?=[A-Za-z._~+/=-]{0,200}\d)[\w.~+/=-]{19,}[\w~+/=-]`,
  'gi'
)
const BEARER_AFTER_ENCODED_SPACE = bearerValueAfterEncodedSpace(20)

const KIND_MARKERS: Partial<Record<SecretKeyKind, string>> = {
  'webhook-url': '[webhook URL removed]',
  'slack-token': '[Slack token removed]',
  'github-token': '[GitHub token removed]',
  'aws-access-key-id': '[AWS key removed]'
}
const markerOf = (kind: SecretKeyKind): string =>
  KIND_MARKERS[kind] ?? (kind.endsWith('key') ? '[API key removed]' : '[login token removed]')
// These need no digit. JWTs have their own rule above.
const TAKEN_AS_FOUND: readonly SecretKeyKind[] = [
  'aws-access-key-id',
  'webhook-url',
  'discord-bot-token',
  'hugging-face-token'
]
const worded = (key: string): boolean => !/\d/.test(key) && !/^glpat-(?=.*[a-z]).*[A-Z]/.test(key)

function redactKeys(text: string, mark = (marker: string, _key: string) => marker): string {
  let out = text
  for (const [shape, marker] of KEYS) {
    out = out.replace(shape, (key) => (worded(key) ? key : mark(marker, key)))
  }
  // After its own rules, which leave the emphasis around a key closed, and take a Bearer value whole.
  out = out
    .replace(JWT, (match, before: string) => {
      return before + mark('[login token removed]', match.slice(before.length))
    })
    .replace(BEARER, (match, emphasis: string, bearer: string) => {
      const before = emphasis + bearer
      return before + mark('[login token removed]', match.slice(before.length))
    })
    .replace(XAI_OR_LINEAR_KEY, (key) => (worded(key) ? key : mark('[API key removed]', key)))
  let found = ''
  out = replaceSecretKeys(
    out,
    (kind) => mark(markerOf(kind), found),
    (key, kind) => {
      found = key
      return kind === 'jwt' || (!TAKEN_AS_FOUND.includes(kind) && worded(key))
    }
  )
  // Last, so it takes nothing from the rules above.
  return out
    .replace(
      BEARER_AFTER_ESCAPE,
      (match, bearer: string) => bearer + mark('[login token removed]', match.slice(bearer.length))
    )
    .replace(BEARER_AFTER_ENCODED_SPACE, (value) => mark('[login token removed]', value))
}

/** Where the keys in one line are. The line holds no break, so breaks can set the marks apart. */
function findKeys(line: string): { start: number; end: number; marker: string }[] {
  const parts = redactKeys(line, (marker, key) => `\n${marker}\n${key.length}\n`).split('\n')
  const keys = []
  let end = 0
  for (let i = 0; i + 2 < parts.length; i += 3) {
    const start = end + parts[i]!.length
    end = start + Number(parts[i + 2])
    keys.push({ start, end, marker: parts[i + 1]! })
  }
  return keys
}

// `_` or `-`, Markdown-escaped, percent-encoded or JSON-escaped.
const ESCAPED = /\\[_-]|(?:%|\\u00)(?:5[Ff]|2[Dd])/g

/** Takes out the keys found in the line as written or unescaped. The rest stays as written. */
function redactLine(line: string): string {
  const escapes = [...line.matchAll(ESCAPED)]
  if (escapes.length === 0) {
    return redactKeys(line)
  }
  const unescaped = line.replace(ESCAPED, (escape) => (/[-Dd]$/.test(escape) ? '-' : '_'))
  let passed = 0
  let added = 0
  // Called with rising positions only.
  const asWritten = (position: number): number => {
    for (; passed < escapes.length && escapes[passed]!.index - added < position; passed++) {
      added += escapes[passed]![0].length - 1
    }
    return position + added
  }
  const keys = findKeys(unescaped).map(({ start, end, marker }) => ({
    start: asWritten(start),
    end: asWritten(end),
    marker
  }))
  // Both, because unescaping can join two keys into one match that ends inside the second.
  keys.push(...findKeys(line))
  keys.sort((a, b) => a.start - b.start || b.end - a.end)
  let out = ''
  let done = 0
  for (const { start, end, marker } of keys) {
    if (start >= done) {
      out += line.slice(done, start) + marker
    }
    done = Math.max(done, end)
  }
  return out + line.slice(done)
}

/** Call it on whole text, before it is formatted, cut or split. */
export function redactPostText(text: string): string {
  const masked = text
    .replace(PRIVATE_KEY, '[private key removed]')
    .replace(WEBHOOK_URL, '[orca webhook URL]')
    .replace(WEBHOOK_KEY, '[orca webhook key]')
  // Going line by line is slow on many short lines.
  return masked.search(ESCAPED) < 0 ? redactKeys(masked) : masked.replace(/.+/g, redactLine)
}

/** Every string in plain data, but not its ids, which answers are matched by. */
export const redactPostStrings = <T>(value: T): T =>
  JSON.parse(JSON.stringify(value), (key, entry) =>
    typeof entry === 'string' && !/id$/i.test(key) ? redactPostText(entry) : entry
  )
