// The one place that reads bot text for risk: secret lines left out on import, and flags on what a shared
// bot carries (secrets, risky setup commands, hidden characters). A flag is a reason to look; no flag
// never means the text is safe.
import { redactString } from '../../observability/redactor'
import { getCommandTokenPathBasename } from '../../shell/command-resolution/command-token-scanner'

// "password: x", "API key is x", "Authorization: Bearer x": a secret word, then a value. Matched against
// the line with camelCase and snake_case split, so accessToken and DATABASE_PASSWORD read as words.
const SECRET_LINE =
  /\b(passwords?|passwd|passcodes?|pins?|api ?keys?|secrets?|tokens?|private ?keys?|cookies?|credentials?|authorization)\b.*?(:|=|\bis\b)\s*\S|\bbearer\s+\S/i
// Shapes keys have even where no word names them.
const SECRET_SHAPE =
  /\b(sk-[\w-]{8,}|sk-ant-[\w-]{8,}|xox[abprse]-[\w-]{8,}|xapp-[\w-]{8,}|gh[opsu]_[\w]{8,}|github_pat_\w{8,}|AKIA[0-9A-Z]{12,}|AIza[\w-]{20,}|tvly-[\w-]{8,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{5,})/
// Providers whose prefix also turns up in names and docs (npm_config_x, hf_hub_download): only a full-length
// key counts, and its own alphabet must carry mixed case (or digits and letters for lowercase-only formats),
// so placeholders such as `npm_xxxx…`, `glpat-your-token…` or `dop_v1_0000…` do not block a share.
// Public keys (Stripe pk_) and test keys (sk_test_) are left alone.
const mixed = (chars: string, length: number) => {
  // Bounded to the key's own chars so repeated prefixes stay linear and lookaheads never cross delimiters.
  const span = Math.min(length - 1, 40)
  return `(?=[${chars}]{0,${span}}[a-z])(?=[${chars}]{0,${span}}[A-Z])[${chars}]{${length}}`
}
const lowerAlnum = (chars: string, letters: string, length: number) => {
  const span = Math.min(length - 1, 40)
  return `(?=[${chars}]{0,${span}}[0-9])(?=[${chars}]{0,${span}}[${letters}])[${chars}]{${length}}`
}
const FULL_LENGTH_KEY = new RegExp(
  `\\b(?:${[
    `npm_${mixed('A-Za-z0-9', 36)}`,
    `hf_${mixed('A-Za-z0-9', 34)}`,
    `gl(?:pat|dt|rt|cbt|ft|agent|soat)-${mixed('\\w-', 20)}`,
    `glptt-${lowerAlnum('a-f0-9', 'a-f', 40)}`,
    `gl(?:oas|ft)-${lowerAlnum('a-f0-9', 'a-f', 64)}`,
    `glimt-${lowerAlnum('a-z0-9', 'a-z', 25)}`,
    `[sr]k_live_${mixed('A-Za-z0-9', 24)}`,
    `whsec_${mixed('A-Za-z0-9+/', 32)}`,
    `xai-${mixed('A-Za-z0-9', 40)}`,
    `gsk_${mixed('A-Za-z0-9', 52)}`,
    `GOCSPX-${mixed('\\w-', 28)}`,
    `ya29\\.${mixed('\\w-', 40)}`,
    `ghr_${mixed('A-Za-z0-9', 36)}`,
    `SG\\.${mixed('\\w-', 22)}\\.[\\w-]{43}`,
    `lin_api_${mixed('A-Za-z0-9', 40)}`,
    `ntn_${mixed('A-Za-z0-9', 40)}`,
    `r8_${mixed('A-Za-z0-9', 37)}`,
    `pypi-AgE${mixed('\\w-', 50)}`,
    `do[opr]_v1_${lowerAlnum('a-f0-9', 'a-f', 64)}`,
    'ASIA[A-Z0-9]{16}\\b',
    `(?:bot)?\\d{5,15}:${mixed('\\w-', 35)}(?![\\w-])`
  ].join('|')})`
)
// A URL's query and sign-in part (user:pass@) often carry its key, as MCP addresses do.
const URL_QUERY = /\b([a-z][a-z0-9+.-]*:\/\/)(?:[^\s/@"'`<>]+@)?([^\s?#"'`<>]*)\?[^\s#"'`<>]*/gi
// Passwords docs write in place of a real one: `$TOKEN`, `$env:TOKEN`, `${TOKEN}`, `%TOKEN%`, `{pass}`, `[REDACTED]`, `***`, `YOUR_TOKEN`.
const PLACEHOLDER_PASSWORD = String.raw`\$(?:env:)?[a-z_]\w*|\$?\{+(?:env:)?[\w.-]+\}+|\$\([^()]*\)|%\w+%|%s|\.{3}|\u2026|\[[\w.-]+\]|\*+|x+|your[-_][\w-]+|pass(?:word|wd)?|token|secret|api[-_]?key`
// `://user:pass@host` or `://:pass@host`, but not `docker://image:tag@sha256:…`. No scheme: matching it is quadratic.
// `'` counts only inside a word, so a quote around a URL still ends it.
const URL_CREDENTIALS = new RegExp(
  `://(?:\\$\\{?env:\\w+\\}?|(?!\\$\\{?env:)(?:[^/\\s@"'\`<>?#:]|\\b'\\b)*):(?!(?:${PLACEHOLDER_PASSWORD})@)(?:[^/\\s@"'\`<>?#]|\\b'\\b)+@(?!sha\\d+:(?!\\d{1,5}\\b))[^/\\s@"'\`<>?#]`,
  'i'
)
const KEY_BLOCK_START = /-----BEGIN [A-Z0-9 ]+-----/
const KEY_BLOCK_END = /-----END [A-Z0-9 ]+-----/

export const BOT_TEXT_LEFT_OUT = '[line left out: it looked like it held a secret]'

function wordsOf(line: string): string {
  return line.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ')
}

// Splits JWTToken but not APIs. Read beside wordsOf, never instead: it breaks up APIkey and PAssword.
function splitAcronyms(words: string): string {
  return words.replace(/([A-Z])(?=[A-Z][a-z]{2})/g, '$1 ')
}

function namesSecret(line: string): boolean {
  const words = wordsOf(line)
  const acronymWords = splitAcronyms(words)
  return SECRET_LINE.test(words) || (acronymWords !== words && SECRET_LINE.test(acronymWords))
}

function hasKeyShape(line: string): boolean {
  return SECRET_SHAPE.test(line) || FULL_LENGTH_KEY.test(line)
}

function looksSecret(line: string): boolean {
  // redactString is the log redactor; anything it would rewrite is a line to leave out.
  return namesSecret(line) || hasKeyShape(line) || redactString(line) !== line
}

type SecretRead = {
  /** The line with each URL's query and sign-in part dropped. */
  line: string
  /** `block-start` opens a key block (BEGIN ... END), `block` is inside one, `line` is a secret line. */
  secret: 'block-start' | 'block' | 'line' | null
}

/** Which lines open a key block (BEGIN ... END) or sit inside one, to the end if it never ends. */
function keyBlockLines(lines: readonly string[]): ('block-start' | 'block' | null)[] {
  let inKeyBlock = false
  return lines.map((raw) => {
    const blockStarts = !inKeyBlock && KEY_BLOCK_START.test(raw)
    if (!inKeyBlock && !blockStarts) {
      return null
    }
    inKeyBlock = !KEY_BLOCK_END.test(blockStarts ? raw.replace(KEY_BLOCK_START, '') : raw)
    return blockStarts ? 'block-start' : 'block'
  })
}

function readSecrets(lines: readonly string[]): SecretRead[] {
  const blocks = keyBlockLines(lines)
  return lines.map((raw, index) => {
    const block = blocks[index]
    if (block) {
      return { line: raw, secret: block }
    }
    const line = raw.replace(URL_QUERY, '$1$2?…')
    return { line, secret: looksSecret(line) ? 'line' : null }
  })
}

/** The text with each line that looks like it holds a secret replaced, and how many were. URLs lose
 *  their query; a key block (BEGIN ... END) is left out whole, to the end if it never ends. */
export function redactBotText(text: string): { text: string; leftOut: number } {
  let leftOut = 0
  const lines: string[] = []
  for (const { line, secret } of readSecrets(text.split('\n'))) {
    if (secret === 'block') {
      continue
    }
    if (secret) {
      leftOut++
      lines.push(BOT_TEXT_LEFT_OUT)
    } else {
      lines.push(line)
    }
  }
  return { text: lines.join('\n'), leftOut }
}

export type BotTextFlagKind = 'secret' | 'pipe-to-shell' | 'sudo' | 'sends-file' | 'hidden-unicode'

/** One reason to look at a line; `line` is 1-based. `secret` blocks sharing; the rest are warnings. */
export type BotTextFlag = { kind: BotTextFlagKind; line: number }

// A URL query parameter whose name says it carries a key (`api_key=`, `accessToken=`, `sig=`).
const SECRET_PARAM_WORDS = new Set([
  'key',
  'apikey',
  'token',
  'secret',
  'password',
  'passwd',
  'pwd',
  'sig',
  'signature',
  'auth',
  'credential',
  'credentials'
])

const TRAILING_URL_DELIMITERS = new Set('"\'`<>)]}.,;:!?')

/** Where a URL ends once the Markdown, quote or punctuation after it is dropped. A loop, since `[…]+$` is quadratic. */
function urlEnd(word: string): number {
  let end = word.length
  while (end > 0 && TRAILING_URL_DELIMITERS.has(word[end - 1])) {
    end--
  }
  return end
}

function hasSecretQueryParam(line: string): boolean {
  for (const word of line.split(/\s+/)) {
    const scheme = word.indexOf('://')
    const query = scheme > 0 ? word.indexOf('?', scheme) : -1
    if (query === -1) {
      continue
    }
    const queryText = word.slice(query + 1, urlEnd(word)).split('#')[0]
    // Decoded as a server reads them, so `%74oken=` is the `token` it is.
    for (const [name, value] of new URLSearchParams(queryText)) {
      const joined = wordsOf(name)
      const words = `${joined} ${splitAcronyms(joined)}`.toLowerCase().split(/[\s.]+/)
      if (value && words.some((part) => SECRET_PARAM_WORDS.has(part))) {
        return true
      }
    }
  }
  return false
}

const FETCH_TOOLS = new Set([
  'curl',
  'wget',
  'irm',
  'iwr',
  'invoke-restmethod',
  'invoke-webrequest'
])
const SHELLS = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'ksh',
  'fish',
  'pwsh',
  'powershell',
  'cmd',
  'iex',
  'invoke-expression',
  'python',
  'python3',
  'node',
  'perl',
  'ruby'
])
const COMMAND_SEPARATORS = new Set(['|', '||', '&&', ';'])
// `bash <(curl …)`, `sh -c "$(curl …)"`, `iex (irm …)` and `iex ((New-Object Net.WebClient).DownloadString(…))`
// run a download as surely as a pipe does.
const FETCH_SUBSTITUTION =
  /(?:<\(|\$\(|\b(?:iex|invoke-expression)\s*\(+)\s*(?:curl|wget|irm|iwr|invoke-restmethod|invoke-webrequest)\b|\b(?:iex|invoke-expression)\s*\(+\s*new-object\b/i
// Options where a leading `@` tells curl to read body data from a file.
const DATA_OPTION = /^(?:-d|--data(?:-binary|-urlencode|-ascii)?|--json)$/
const FORM_OPTION = /^(?:-F|--form)$/
const UPLOAD_OPTION = /^(?:-T|--upload-file)$/
// A quoted Windows path such as "C:\Program Files\sudo.exe": one word where it names the command, as a shell reads it.
const COMMAND_WORD = /"[a-z]:[\\/][^"|&;]*"|\S+/gi

/** Whether the word at `index` is where a command starts: first, or after a pipe, &&, ; or a `$` prompt. */
function startsCommand(words: readonly string[], index: number): boolean {
  return index === 0 || COMMAND_SEPARATORS.has(words[index - 1]) || words[index - 1] === '$'
}

/** The line's words, with pipes, && and ; as words of their own and quotes stripped. */
function commandWords(line: string): string[] {
  const words: string[] = []
  for (const token of line.replace(/\|\|?|&&|;/g, ' $& ').match(COMMAND_WORD) ?? []) {
    const quotedArgument = token.startsWith('"') && !startsCommand(words, words.length)
    for (const piece of quotedArgument ? token.split(/\s+/) : [token]) {
      const word = piece.replace(/^["'`(]+|["'`)]+$/g, '')
      if (word) {
        words.push(word)
      }
    }
  }
  return words
}

/** The command a word names, the same for `/usr/bin/curl`, `curl` and `C:\Windows\System32\curl.exe`;
 *  none for an option, so `-d@C:\temp\curl.exe` stays an argument. */
function commandName(word: string): string {
  if (word.startsWith('-')) {
    return ''
  }
  return getCommandTokenPathBasename(word)
    .toLowerCase()
    .replace(/\.(?:exe|cmd|bat|ps1)$/, '')
}

// What sudo takes before the command it runs: options, `--` and NAME=value.
const SUDO_ARGUMENT = /^(?:-.|[a-z_]\w*=)/i
// The next word is the option's value: `-u root` or `-Eu root`, but not `-uroot` or `--user=root`.
const SUDO_VALUE_OPTION =
  /^(?:-[^-CDRTUghprtu]*[CDRTUghprtu]|--(?:chdir|chroot|close-from|command-timeout|group|host|other-user|prompt|role|type|user))$/

function pipesToShell(words: readonly string[], line: string): boolean {
  if (FETCH_SUBSTITUTION.test(line)) {
    return true
  }
  let fetched = false
  for (let index = 0; index < words.length; index++) {
    const name = commandName(words[index])
    if (FETCH_TOOLS.has(name)) {
      fetched = true
    } else if (fetched && words[index] === '|') {
      let next = index + 1
      while (
        next < words.length &&
        (commandName(words[next]) === 'sudo' ||
          (next > index + 1 && SUDO_ARGUMENT.test(words[next])))
      ) {
        const hasValue =
          SUDO_VALUE_OPTION.test(words[next]) && !COMMAND_SEPARATORS.has(words[next + 1])
        next += hasValue ? 2 : 1
      }
      if (next < words.length && SHELLS.has(commandName(words[next]))) {
        return true
      }
    }
  }
  return false
}

/** `sudo` where a command starts: first on the line, or after a pipe, && or ;. */
function runsSudo(words: readonly string[]): boolean {
  return words.some(
    (word, index) =>
      commandName(word) === 'sudo' && index + 1 < words.length && startsCommand(words, index)
  )
}

/** curl sending a local file: `-d @file`, `--json @file`, `-F field=@file` or `-T file`. */
function sendsFile(words: readonly string[]): boolean {
  let curl = false
  for (let index = 0; index < words.length; index++) {
    const word = words[index]
    if (commandName(word) === 'curl') {
      curl = true
      continue
    }
    if (!curl) {
      continue
    }
    if (COMMAND_SEPARATORS.has(word)) {
      curl = false
      continue
    }
    const equals = word.startsWith('--') ? word.indexOf('=') : -1
    const option = equals === -1 ? word : word.slice(0, equals)
    const value = equals === -1 ? (words[index + 1] ?? '') : word.slice(equals + 1)
    if (
      UPLOAD_OPTION.test(option) ||
      (DATA_OPTION.test(option) && value.startsWith('@')) ||
      (FORM_OPTION.test(option) && /^[^=]*=[@<]/.test(value)) ||
      /^-d@|^-F[^=]*=[@<]/.test(word)
    ) {
      return true
    }
  }
  return false
}

// The characters shared bot text may never carry, the same set as Orca Cloud's unsafe-share-text:
// C0 and C1 controls with DEL, the Bidi_Control set (U+061C, U+200E-U+200F, U+202A-U+202E,
// U+2066-U+2069) and zero-width characters (U+200B-U+200D, U+FEFF). Escaped, since they are invisible.
const UNSAFE_TEXT_SOURCE =
  '[\\u0000-\\u001f\\u007f-\\u009f\\u061c\\u200b-\\u200f\\u202a-\\u202e\\u2066-\\u2069\\ufeff]'
const UNSAFE_TEXT = new RegExp(UNSAFE_TEXT_SOURCE, 'u')
const UNSAFE_TEXT_ALL = new RegExp(UNSAFE_TEXT_SOURCE, 'gu')

/** Whether one-line text (a name, a purpose) holds a character shared text may not carry. */
export function hasUnsafeText(value: string): boolean {
  return UNSAFE_TEXT.test(value)
}

/** The text with each unsafe character replaced by a space. */
export function withoutUnsafeText(value: string): string {
  return value.replace(UNSAFE_TEXT_ALL, ' ')
}

/** A body line (SOUL, skills, memory) may hold tabs and a CRLF's CR; nothing else from the set. */
const hasHiddenUnicode = (line: string): boolean => hasUnsafeText(line.replace(/[\t\r]/g, ''))

const WARNINGS: [BotTextFlagKind, (words: readonly string[], line: string) => boolean][] = [
  ['pipe-to-shell', pipesToShell],
  ['sudo', runsSudo],
  ['sends-file', sendsFile],
  ['hidden-unicode', (_words, line) => hasHiddenUnicode(line)]
]

/** Every flag on the text, at most one of each kind per line, in line order. */
export function scanBotText(text: string): BotTextFlag[] {
  const lines = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).split('\n')
  const flags: BotTextFlag[] = []
  keyBlockLines(lines).forEach((block, index) => {
    const raw = lines[index]
    const line = index + 1
    // Narrower than what import leaves out: only key shapes, key blocks, URL credentials and keys in a URL query.
    if (
      block !== null ||
      hasKeyShape(raw) ||
      URL_CREDENTIALS.test(raw) ||
      hasSecretQueryParam(raw)
    ) {
      flags.push({ kind: 'secret', line })
    }
    const words = commandWords(raw)
    for (const [kind, detect] of WARNINGS) {
      if (detect(words, raw)) {
        flags.push({ kind, line })
      }
    }
  })
  return flags
}

/** A text's line count as an editor shows it: a final newline adds no line. */
export function textLineCount(text: string): number {
  return text.replace(/\n$/, '').split('\n').length
}
