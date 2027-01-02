// The one list of key shapes, read by every scan that hides or flags keys: a new kind goes here, once.
// Each needs its full length, and most need mixed characters, so placeholders, names and ids stay.
// Public keys (Stripe pk_) and test keys (sk_test_) are left alone. Lists keep their own markers and
// looser rules. Orca Cloud mirrors the shapes for its posts.

import { findJwtSpans, replaceJwts } from './jwt-redaction'

// Lookaheads stay inside the key's own characters and stop after 40, so long runs stay linear.
const seen = (chars: string, length: number, wanted: string) =>
  `(?=[${chars}]{0,${Math.min(length - 1, 40)}}[${wanted}])`
const body = (chars: string, length: number) => `[${chars}]{${length},}`
/** Both cases. */
const mixed = (chars: string, length: number) =>
  seen(chars, length, 'a-z') + seen(chars, length, 'A-Z') + body(chars, length)
/** Digits and letters, for keys written in one case. */
const alnum = (chars: string, length: number) =>
  seen(chars, length, '0-9') + seen(chars, length, 'A-Za-z') + body(chars, length)
const either = (chars: string, length: number) =>
  `(?:${mixed(chars, length)}|${alnum(chars, length)})`

const WORD = 'A-Za-z0-9'
const HEX = 'a-f0-9'
const URL_SAFE = '\\w-'
/** Ends here: a longer run is something else. One `_` may close emphasis. */
const END = '(?!-|_*[A-Za-z0-9])'
/** A URL's slash, also as JSON writes it. */
const S = '\\\\?/'
const HTTPS = `(?:https:${S}${S})?`
// Needs its https, or every word would start a search for a host name.
const HOST = `(?<=https:${S}${S})(?:[\\w-]{1,63}\\.){1,4}`
const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
// A Telegram token looks like `<number>:<name>`, so not in an ARN or `file.ts:<line>:`, nor in
// `git show <commit>:<Name>.tsx`. A label such as `bot.token:`, or a line number from grep, may stand before it.
const NOT_IN_REF =
  '(?<![:./][\\w-]{0,40}(?<![Tt]oken|TOKEN|[Bb]ot|BOT|[Kk]ey|KEY|[Tt]elegram|TELEGRAM|:\\d{1,6}):)'
const NOT_CODE_FILE = '(?!(?:\\.[a-z]+)?\\.(?:[jt]sx?|py|go|rs|java|kt|swift|cs)\\b)'
// A Discord token opens with its bot's id, 17 to 20 digits, in base64.
const BASE64_DIGITS = '(?:[MNO][DTjz][AEIMQUYcgk][wxyz0-5]){5,6}[\\w-]{0,3}'

const SHAPES = {
  'openai-key': `sk-(?:(?:proj|svcacct|admin)-${either(URL_SAFE, 40)}|${either(WORD, 32)}[\\w-]*)`,
  'anthropic-key': `sk-ant-${either(URL_SAFE, 40)}`,
  'openrouter-key': `sk-or-v1-${alnum(HEX, 64)}`,
  'xai-api-key': `xai-${either(WORD, 40)}${END}`,
  'groq-key': `gsk_${mixed(WORD, 52)}`,
  'hugging-face-token': `hf_${mixed(WORD, 34)}`,
  'replicate-token': `r8_${mixed(WORD, 37)}`,
  'github-token': `(?:gh[pousr]_${either(WORD, 36)}|github_pat_${either('\\w', 36)}|ghs_\\d{1,12}_eyJ[\\w-]{10,200}\\.[\\w-]{10,}\\.[\\w-]{10,})`,
  'gitlab-token': `(?:gl(?:pat|dt|rt|cbt|ft|agent|soat)-${mixed(URL_SAFE, 20)}(?:\\.[0-9A-Za-z]{2}\\.[0-9A-Za-z]{7,})?|glptt-${alnum(HEX, 40)}|gl(?:oas|ft)-${alnum(HEX, 64)}|glimt-${alnum('a-z0-9', 25)})`,
  'aws-access-key-id': '(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])',
  'google-api-key': 'AIza[\\w-]{35}(?![A-Za-z0-9-])',
  'google-oauth-token': `(?:GOCSPX-${mixed(URL_SAFE, 28)}|ya29\\.(?:[\\w-]{1,20}\\.)?${mixed(URL_SAFE, 40)}|(?<![+/])1//${seen(URL_SAFE, 40, '0-9')}${mixed(URL_SAFE, 40)})`,
  'slack-token': `(?:xoxe\\.)?(?:xox[abeoprs]|xapp|xwfp)-(?:\\d{1,16}-){0,4}${either(`${WORD}-`, 20)}`,
  'telegram-bot-token': `${NOT_IN_REF}(?:bot)?\\d{5,15}:${seen(URL_SAFE, 35, 'a-z')}${seen(URL_SAFE, 35, 'A-Z')}[\\w-]{34,35}${END}${NOT_CODE_FILE}`,
  'discord-bot-token': `${BASE64_DIGITS}\\.[\\w-]{6}\\.${mixed(URL_SAFE, 27)}`,
  'webhook-url': `${HTTPS}(?:${[
    `hooks\\.slack(?:-gov)?\\.com${S}(?:services|triggers)${S}[A-Z0-9]{8,}${S}\\w{8,}${S}${either(WORD, 24)}`,
    `discord(?:app)?\\.com${S}api${S}(?:v\\d+${S})?webhooks${S}\\d{17,20}${S}${either(URL_SAFE, 60)}`,
    `open\\.(?:feishu\\.cn|larksuite\\.com)${S}open-apis${S}bot${S}(?:v2${S})?hook${S}${UUID}`,
    `${HOST}webhook\\.office\\.com${S}webhookb2${S}${UUID}@${UUID}${S}IncomingWebhook${S}[0-9a-f]{32}${S}${UUID}`,
    `${HOST}(?:logic\\.azure|api\\.powerplatform)\\.com(?::\\d+)?${S}[^\\s"'<>\`]{1,600}?[?&;]sig=${mixed(`${URL_SAFE}%+/=`, 36)}`
  ].join('|')})`,
  'orca-webhook-key': 'orcawh_[\\w-]{43}',
  'linear-api-key': `lin_api_${either(WORD, 40)}${END}`,
  'notion-token': `ntn_${mixed(WORD, 40)}`,
  'npm-token': `npm_${mixed(WORD, 36)}`,
  'pypi-token': `pypi-AgE${mixed(URL_SAFE, 50)}`,
  'stripe-key': `(?:[sr]k_live_${mixed(WORD, 24)}|whsec_${mixed(`${WORD}+/`, 32)})`,
  'sendgrid-key': `SG\\.${mixed(URL_SAFE, 22)}\\.[\\w-]{43}`,
  'digitalocean-token': `do[opr]_v1_${alnum(HEX, 64)}`,
  'supabase-key': `(?:sb_secret_${mixed(URL_SAFE, 22)}|sbp_${alnum(HEX, 40)})`,
  'shopify-token': `shp(?:at|rt)_${alnum(WORD, 32)}`,
  'sentry-token': `sntrys_eyJ[\\w=+/-]{80,}`,
  'tailscale-key': `tskey-(?:api|auth|client|scim|webhook)-[A-Za-z0-9]{10,}-${either(WORD, 18)}`,
  'doppler-token': `dp\\.(?:ct|pt|sa|said|scim|audit|st(?:\\.[a-z0-9_-]{2,35})?)\\.${mixed(WORD, 40)}`,
  '1password-token': `ops_eyJ[\\w=+/-]{200,}`
}

export type SecretKeyKind = keyof typeof SHAPES | 'jwt'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the keys of a literal
const KINDS = Object.keys(SHAPES) as (keyof typeof SHAPES)[]
// One group per kind, so a match says which it is.
const ANY_KEY = `(?:${KINDS.map((kind) => `(${SHAPES[kind]})`).join('|')})`
const FIND_ALL = new RegExp(`(?<![A-Za-z0-9])${ANY_KEY}`, 'g')
// The last character of a written-out `\n`, `\u0022`, `\x22`, `%2F` or `%252F` is not a word the key is part of.
// Only JSON's letters count: after any other, a backslash is more likely a Windows path's.
export const ESCAPE =
  '(?:\\\\(?:[bfnrt]|u[\\dA-Fa-f]{4}|x[\\dA-Fa-f]{2})|%(?:25){0,3}[\\dA-Fa-f]{2})'
const FIND_AFTER_ESCAPE = new RegExp(`(${ESCAPE})(${ANY_KEY})`, 'g')
// Such a key stays when more is joined on. Its match may hold the start of the next key, address, label or path,
// and the rules that run after this list would then miss those.
const MORE_AFTER = /^(?:[-_]*[A-Za-z0-9]|:[\\/]|\/[\w.-]+\/)/
const MORE_INSIDE =
  /(?:key|token|secret|pass(?:word|wd|phrase)?|pwd|bearer|authorization)(?:=|$)|-----BEGIN$|(?:(?<![A-Za-z0-9./])\/[\w.-]+|\/(?:home|Users))\//i

export const SECRET_KEY_KINDS: readonly SecretKeyKind[] = [...KINDS, 'jwt']

/** Where each whole key sits in `text`, for scans that merge several kinds of mask. */
export function findSecretKeySpans(
  text: string
): { start: number; end: number; kind: SecretKeyKind }[] {
  const spans = [...text.matchAll(FIND_ALL)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
    kind: KINDS[match.slice(1).findIndex((group) => group !== undefined)]!
  }))
  for (const match of text.matchAll(FIND_AFTER_ESCAPE)) {
    const [whole, escape, key] = match
    const end = match.index + whole.length
    if (!MORE_AFTER.test(text.slice(end)) && !MORE_INSIDE.test(key!)) {
      const kind = KINDS[match.slice(3).findIndex((group) => group !== undefined)]!
      spans.push({ start: match.index + escape!.length, end, kind })
    }
  }
  return [...spans, ...findJwtSpans(text).map((span) => ({ ...span, kind: 'jwt' as const }))]
}

export const holdsSecretKey = (text: string): boolean =>
  text.search(FIND_ALL) >= 0 ||
  text.search(FIND_AFTER_ESCAPE) >= 0 ||
  replaceJwts(text, () => '') !== text

/** The text with each whole key replaced by its kind's marker, but for those `keep` leaves. */
export function replaceSecretKeys(
  text: string,
  marker: (kind: SecretKeyKind) => string,
  keep?: (key: string, kind: SecretKeyKind) => boolean
): string {
  const mark = (key: string, groups: unknown[]) => {
    const kind = KINDS[groups.findIndex((group) => group !== undefined)]!
    return keep?.(key, kind) ? key : marker(kind)
  }
  const out = replaceJwts(
    text.replace(FIND_ALL, (key: string, ...groups) => mark(key, groups)),
    (key) => (keep?.(key, 'jwt') ? key : marker('jwt'))
  )
  // Last, so it cannot cut short a key or JWT found without it.
  return out.replace(FIND_AFTER_ESCAPE, (match: string, escape: string, key: string, ...groups) => {
    const after = out.slice(groups.at(-2) + match.length)
    return MORE_AFTER.test(after) || MORE_INSIDE.test(key) ? match : escape + mark(key, groups)
  })
}
