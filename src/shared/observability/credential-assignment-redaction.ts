import { replaceMergedSpans, type RedactionSpan } from './known-secret-redaction'

const LINE_END = /[\r\n\u2028\u2029]/
export const HORIZONTAL_SPACE = String.raw`[^\S\r\n\u2028\u2029]*`
const START_OF_LINE = String.raw`(?<=${LINE_END.source}${HORIZONTAL_SPACE})`
const END_OF_LINE = String.raw`(?=${HORIZONTAL_SPACE}(?:${LINE_END.source}|$))`
// Only skip recognizable diagnostics. A quoted or bare value may legitimately wrap after its label.
const NEXT_LINE = String.raw`${HORIZONTAL_SPACE}${LINE_END.source}\s*`
export const NEXT_DIAGNOSTIC = String.raw`${NEXT_LINE}(?:(?:[A-Z]\w*)?(?:Error|Exception):[ \t]+|at[ \t]+(?:(?:async|new)[ \t]+)?\S+[ \t]+\()`
const CREDENTIAL_ASSIGNMENT = new RegExp(
  String.raw`(?<![\w-])(?:\\?["'])?([\w-]+)(?:\\?["'])?\s*[:=](?!${NEXT_DIAGNOSTIC})\s*`,
  'gi'
)
// A padded token can look like an empty assignment. Stop before any diagnostic on the next line.
// Quotes must close around the name: `"secret=a b"` is the outer label's value.
const FOLLOWING_LABEL = String.raw`(?<quote>\\?["']|)([\w-]+)\k<quote>\s*[:=](?=\s*(?:[^\s=,;&]|=+${HORIZONTAL_SPACE}\\?["']))(?!${NEXT_DIAGNOSTIC})\s*`
const LINE_START = new RegExp(START_OF_LINE, 'y')
const LINE_START_MARKER = new RegExp(
  String.raw`${START_OF_LINE}(["']?)\[redacted:[\w-]+\]\1${END_OF_LINE}`,
  'y'
)
const ENV_QUOTED_VALUE = String.raw`"[^"\\]*(?:\\[\s\S][^"\\]*)*"|'[^'\\]*(?:\\[\s\S][^'\\]*)*'`
export const QUOTED_LINE_VALUE = String.raw`(?:${ENV_QUOTED_VALUE})${END_OF_LINE}`
const FIELD_END = new RegExp(String.raw`${END_OF_LINE}|(?=[ \t]*[,;}\]]|[ \t]+[\w-]+[ \t]*=)`, 'y')
// A truncated field can run into the opening quote of the next credential.
const TRAILING_LABEL = /(?:^|[\s,;&{]{1,8})([\w-]+)[ \t]*[:=][ \t]*(?:\\?["'])?$/
const CREDENTIAL_NAME =
  /(?:apikey|token|secret|password|passphrase|bearer|authorization|privkey|privatekey|secretkey|secretaccesskey)$/i
const BARE_CREDENTIAL_NAME = /^(?:api[-_]?key|token|secret|password|bearer|authorization)$/i
// Upper case only, so names such as first_pass and old_pwd stay readable.
const SHORT_PASSWORD_NAME = /_(?:PASS|PWD|PASSWD|passwd)$/
const SHORT_PASSWORD_LABEL = /_(?:PASS|PWD|passwd)/
const ENV_LABEL = /^[A-Z_][A-Z0-9_]*\s*=/
export const AUTH_SCHEME = '(?:Basic|Bearer|Token)'
const WRAPPED_SCHEME = new RegExp(String.raw`${AUTH_SCHEME}${NEXT_LINE}`, 'iy')
const VALUE_PREFIX = new RegExp(
  String.raw`${FOLLOWING_LABEL}|${AUTH_SCHEME}(?!${NEXT_DIAGNOSTIC})\s+(?=[^\s=:])|=+${HORIZONTAL_SPACE}(?=\\?["'])`,
  'iy'
)

export const isCredentialName = (name: string): boolean =>
  CREDENTIAL_NAME.test(name.replace(/[-_]/g, ''))

export const isShortPasswordName = (name: string): boolean => SHORT_PASSWORD_NAME.test(name)

function quoteEnd(input: string, start: number, quote: string, escaped: boolean) {
  let at = input.indexOf(quote, start)
  while (at !== -1) {
    let from = at
    while (from > start && input[from - 1] === '\\') {
      from--
    }
    const slashes = at - from
    if (escaped ? slashes % 4 === 1 : slashes % 2 === 0) {
      break
    }
    at = input.indexOf(quote, at + 1)
  }
  // Only cross a line break if the closing quote ends a field.
  const end = at === -1 ? input.length : at + 1
  FIELD_END.lastIndex = end
  if (at === -1 || !FIELD_END.test(input)) {
    const lineEnd = input.slice(start, end).search(LINE_END)
    if (lineEnd !== -1) {
      return { end: start + lineEnd, closed: false }
    }
  }
  return { end, closed: at !== -1 }
}

export function quotedCredentialSpan(
  input: string,
  start: number,
  protects: (name: string) => boolean
) {
  const escaped = input[start] === '\\' && /["']/.test(input[start + 1] ?? '')
  const quote = input[start + (escaped ? 1 : 0)]
  if (quote !== '"' && quote !== "'") {
    return undefined
  }
  const quoteSize = escaped ? 2 : 1
  const content = start + quoteSize
  const { end, closed } = quoteEnd(input, content, quote, escaped)
  if (end < input.length && !/[ \t,;}\]&]/.test(input[end]!)) {
    const next = TRAILING_LABEL.exec(input.slice(content, end))
    // At a line break a padded value can look like a label. Require a separate field.
    if (
      next &&
      protects(next[1]!) &&
      (!LINE_END.test(input[end]!) || /[,;&{]/.test(next[0]) || (!closed && next.index > 0))
    ) {
      return { end: content + next.index, quoteSize, closed: true }
    }
  }
  return { end, quoteSize, closed }
}

function credentialValueSpan(input: string, start: number) {
  const quoted = quotedCredentialSpan(input, start, isCredentialName)
  if (quoted) {
    return quoted
  }
  let end = start
  while (end < input.length && !/\s/.test(input[end]!)) {
    end++
  }
  return { end, quoteSize: 0, closed: false }
}

const independentLabel = (label: string, name: string) =>
  isCredentialName(name) ||
  isShortPasswordName(name) ||
  (ENV_LABEL.test(label) && !LINE_END.test(label))

// Leave a new, independently protected line to its own matcher. Otherwise cover nested labels too.
export function wrappedValueStart(
  input: string,
  start: number,
  independent: (label: string, name: string) => boolean,
  authorization: boolean
): number | undefined {
  LINE_START.lastIndex = start
  const wrapped = LINE_START.test(input)
  let at = start
  for (;;) {
    VALUE_PREFIX.lastIndex = at
    const next = VALUE_PREFIX.exec(input)
    if (!next) {
      return at
    }
    const name = next[2]
    if (at === start) {
      // A lone scheme on a direct assignment can precede unrelated prose on the next line.
      if (!name && !wrapped && !authorization && LINE_END.test(next[0])) {
        return at
      }
      if (name && wrapped && independent(next[0], name)) {
        WRAPPED_SCHEME.lastIndex = VALUE_PREFIX.lastIndex
        if (!WRAPPED_SCHEME.test(input)) {
          return undefined
        }
      }
    }
    at = VALUE_PREFIX.lastIndex
  }
}

/** Run after every other rule: a value taken here could otherwise hide the start of a longer secret from them. */
export function redactShortPasswordAssignments(input: string): string {
  return SHORT_PASSWORD_LABEL.test(input)
    ? redactCredentialAssignments(
        input,
        (name, valueStart) =>
          isShortPasswordName(name) && !input.startsWith('[redacted:', valueStart)
      )
    : input
}

type CredentialNameTest = (name: string, valueStart: number) => boolean

/** Assignment values to mask, plus the label when it is a bare credential name. */
export function findCredentialAssignmentSpans(
  input: string,
  isCredential: CredentialNameTest = isCredentialName
): RedactionSpan[] {
  const spans: RedactionSpan[] = []
  let nextLabelAt = -1
  CREDENTIAL_ASSIGNMENT.lastIndex = 0
  for (
    let match = CREDENTIAL_ASSIGNMENT.exec(input);
    match;
    match = CREDENTIAL_ASSIGNMENT.exec(input)
  ) {
    const start = CREDENTIAL_ASSIGNMENT.lastIndex
    if (!isCredential(match[1]!, start)) {
      continue
    }
    LINE_START_MARKER.lastIndex = start
    if (LINE_START_MARKER.test(input)) {
      continue
    }
    const valueStart = wrappedValueStart(
      input,
      start,
      independentLabel,
      /authorization$/i.test(match[1]!)
    )
    if (valueStart === undefined) {
      nextLabelAt = start
      continue
    }
    const span = credentialValueSpan(input, valueStart)
    const env = ENV_LABEL.test(match[0]) && !LINE_END.test(match[0])
    // An inner quote after a scheme or nested label cannot end an unquoted .env value.
    const quote =
      env && valueStart !== start ? '' : input.slice(valueStart, valueStart + span.quoteSize)
    const separated = !span.quoteSize && input[span.end - 1] === ','
    const envMarker = env && (separated || input.slice(start, span.end) === '[redacted:env-value]')
    // Keep .env markers and adjacent fields stable on the next pass.
    const preserveLabel =
      env ||
      !BARE_CREDENTIAL_NAME.test(match[1]!) ||
      (match.index === nextLabelAt &&
        (ENV_LABEL.test(match[0]) || (span.end < input.length && !LINE_END.test(input[span.end]!))))
    const marker = envMarker ? '[redacted:env-value]' : '[redacted:labeled-kv]'
    // Keep the standalone Bearer rule from taking "BEARER =" before the environment pass.
    const label = match[0].replace(/(\bBearer)\s+=/i, '$1=')
    // A kept label stays outside the span unless it is rewritten, so other spans can still cover it.
    const labelStart = !preserveLabel || label !== match[0] ? match.index : start
    const closing = span.closed ? quote : ''
    spans.push({
      start: labelStart,
      end: span.end,
      mask: !preserveLabel
        ? marker
        : `${labelStart === start ? '' : label}${quote}${marker}${closing}`
    })
    CREDENTIAL_ASSIGNMENT.lastIndex = span.end
  }
  return spans
}

export function redactCredentialAssignments(
  input: string,
  isCredential: CredentialNameTest = isCredentialName
): string {
  return replaceMergedSpans(input, findCredentialAssignmentSpans(input, isCredential))
}

// `--token value` has no = or : for the rules above. Precision first: only a token-shaped value is
// hidden, and only when an argument can end right after it. Short, dotted or unusual ones stay.
const FLAG_ARGUMENT =
  /(?<![\w-])(--(?!no-|with-)([a-z][\w-]*)[ \t]+((?:\\?["'])?))((?:(?<=["'])-)?[a-z0-9_~+][a-z0-9_~+-]*={0,2})(?=\3(?:$|[\s)\]};,|&><]|(?<=["']):(?:\s|$)|(?:\\?"|['`])(?=$|[\s)\]};,|&><"'`:])))/gi

const isCredentialFlag = (name: string, value: string): boolean =>
  isCredentialName(name) && value.length >= 16 && /[a-z]/i.test(value) && /\d/.test(value)

/** The token-shaped values after credential flags such as `--token`. */
export function findCredentialFlagSpans(input: string): RedactionSpan[] {
  return [...input.matchAll(FLAG_ARGUMENT)]
    .filter((m) => isCredentialFlag(m[2]!, m[4]!))
    .map((m) => {
      const start = m.index + m[1]!.length
      return { start, end: start + m[4]!.length, mask: '[redacted:labeled-kv]' }
    })
}

export function redactCredentialFlags(input: string): string {
  return replaceMergedSpans(input, findCredentialFlagSpans(input))
}
