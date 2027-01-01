import { replaceSecretKeys, type SecretKeyKind } from '../observability/secret-key-shapes'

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

/** Call it on whole text, before it is formatted, cut or split. */
export function redactPostText(text: string): string {
  let out = text
    .replace(PRIVATE_KEY, '[private key removed]')
    .replace(WEBHOOK_URL, '[orca webhook URL]')
    .replace(WEBHOOK_KEY, '[orca webhook key]')
  for (const [key, marker] of KEYS) {
    out = out.replace(key, (match) => (worded(match) ? match : marker))
  }
  // After its own rules, which leave the emphasis around a key closed, and take a Bearer value whole.
  out = out
    .replace(JWT, '$1[login token removed]')
    .replace(BEARER, '$1$2[login token removed]')
    .replace(XAI_OR_LINEAR_KEY, (key) => (worded(key) ? key : '[API key removed]'))
  return replaceSecretKeys(
    out,
    markerOf,
    (key, kind) => kind === 'jwt' || (!TAKEN_AS_FOUND.includes(kind) && worded(key))
  )
}

/** Every string in plain data, but not its ids, which answers are matched by. */
export const redactPostStrings = <T>(value: T): T =>
  JSON.parse(JSON.stringify(value), (key, entry) =>
    typeof entry === 'string' && !/id$/i.test(key) ? redactPostText(entry) : entry
  )
