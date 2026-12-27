// Takes keys and login tokens out of posts this computer sends to a chat app itself. Mirror of the
// token rules Orca Cloud applies to the posts it sends; a guard against accidents, not a boundary.
const PRIVATE_KEY =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----(?:(?:(?!-----BEGIN )[\s\S]){1,16384}?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|(?:\r?\n[ \t]*[A-Za-z0-9+/=]{16,})+)/g
const WEBHOOK_KEY = /orcawh_[\w-]+/g
const AWS_KEY = /(?<![A-Za-z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])/g
// Taken out only with a digit in them, so worded placeholders and names stay.
const KEYS: readonly [RegExp, string][] = [
  [
    /(?<![A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{21,}[A-Za-z0-9])(?![A-Za-z0-9])/g,
    '[GitHub token removed]'
  ],
  [
    /(?<![A-Za-z0-9-])(?:xox[abprs]|xapp)-[A-Za-z0-9-]{19,}[A-Za-z0-9](?![A-Za-z0-9])/g,
    '[Slack token removed]'
  ],
  [
    /(?<![A-Za-z0-9-])sk-(?:(?:ant|proj|svcacct|admin)-[A-Za-z0-9_-]{19,}[A-Za-z0-9]|[A-Za-z0-9]{32,})(?![A-Za-z0-9])/g,
    '[API key removed]'
  ]
]
// A JWT anywhere in its run of characters. The lookahead checks a run once, so long runs stay linear.
const JWT =
  /(?<![\w-])(?=[\w-]+\.[\w-]{10,}\.[\w-]{10,}(?<!_))([\w-]*?)eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}(?<!_)/g
// Long and with a digit, so words after "Bearer" stay.
const BEARER =
  /(?<![A-Za-z0-9])(Bearer[ \t]+)(?=[A-Za-z._~+/=-]*\d)[A-Za-z0-9._~+/=-]{19,}[A-Za-z0-9+/=]/gi

/** Call it on whole text, before it is formatted, cut or split. */
export function redactPostText(text: string): string {
  let out = text
    .replace(PRIVATE_KEY, '[private key removed]')
    .replace(WEBHOOK_KEY, '[orca webhook key]')
    .replace(AWS_KEY, '[AWS key removed]')
  for (const [key, marker] of KEYS) {
    out = out.replace(key, (match) => (/\d/.test(match) ? marker : match))
  }
  return out.replace(JWT, '$1[login token removed]').replace(BEARER, '$1[login token removed]')
}

/** Every string in plain data, but not its ids, which answers are matched by. */
export function redactPostStrings<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (key, entry) =>
      typeof entry === 'string' && !/id$/i.test(key) ? redactPostText(entry) : entry
    )
  )
}
