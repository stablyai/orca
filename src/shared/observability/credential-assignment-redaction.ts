const LINE_END = /[\r\n\u2028\u2029]/
export const HORIZONTAL_SPACE = String.raw`[^\S\r\n\u2028\u2029]*`
const START_OF_LINE = String.raw`(?<=${LINE_END.source}${HORIZONTAL_SPACE})`
const END_OF_LINE = String.raw`(?=${HORIZONTAL_SPACE}(?:${LINE_END.source}|$))`
// Only skip recognizable diagnostics. A quoted or bare value may legitimately wrap after its label.
const NEXT_LINE = String.raw`${HORIZONTAL_SPACE}${LINE_END.source}\s*`
export const NEXT_DIAGNOSTIC = String.raw`${NEXT_LINE}(?:(?:[A-Z]\w*)?(?:Error|Exception):[ \t]+|at[ \t]+(?:(?:async|new)[ \t]+)?\S+[ \t]+\()`
const CREDENTIAL_ASSIGNMENT = new RegExp(
  String.raw`(?<![\w-])(?:\\?["'])?([\w-]+)(?:\\?["'])?\s*[:=](?!${NEXT_DIAGNOSTIC})\s*`,
  'g'
)
// A padded token can look like an empty assignment. Stop before any diagnostic on the next line.
// Quotes must close around the name: `"secret=a b"` is the outer label's value.
const FOLLOWING_LABEL = String.raw`(?<quote>\\?["']|)([\w-]+)\k<quote>\s*[:=](?=\s*(?:[^\s=,;&]|=+${HORIZONTAL_SPACE}\\?["']))(?!${NEXT_DIAGNOSTIC})\s*`
const LINE_START = new RegExp(START_OF_LINE, 'y')
const LINE_START_MARKER = new RegExp(
  String.raw`${START_OF_LINE}(["']?)\[redacted:[\w-]+\]\1${END_OF_LINE}`,
  'y'
)
// Only a quote closing at the end of a line may span newlines.
const ENV_QUOTED_VALUE = String.raw`"[^"\\]*(?:\\[\s\S][^"\\]*)*"|'[^'\\]*(?:\\[\s\S][^'\\]*)*'`
export const QUOTED_LINE_VALUE = String.raw`(?:${ENV_QUOTED_VALUE})${END_OF_LINE}`
const QUOTED_LINE = new RegExp(QUOTED_LINE_VALUE, 'y')
const CREDENTIAL_NAME =
  /(?:apikey|token|secret|password|bearer|authorization|privkey|privatekey|secretkey)$/i
const BARE_CREDENTIAL_NAME = /^(?:api[-_]?key|token|secret|password|bearer|authorization)$/i
// Upper case only, so names such as first_pass and old_pwd stay readable.
const SHORT_PASSWORD_NAME = /_(?:PASS|PWD|PASSWD|passwd)$/
const SHORT_PASSWORD_LABEL = /_(?:PASS|PWD|passwd)/
const ENV_LABEL = /^[A-Z_][A-Z0-9_]*\s*=/
const AUTH_SCHEME = '(?:Basic|Bearer|Token)'
const WRAPPED_SCHEME = new RegExp(String.raw`${AUTH_SCHEME}${NEXT_LINE}`, 'iy')
const VALUE_PREFIX = new RegExp(
  String.raw`${FOLLOWING_LABEL}|${AUTH_SCHEME}(?!${NEXT_DIAGNOSTIC})\s+(?=[^\s=:])|=+${HORIZONTAL_SPACE}(?=\\?["'])`,
  'iy'
)

export const isCredentialName = (name: string): boolean =>
  CREDENTIAL_NAME.test(name.replace(/[-_]/g, ''))

export const isShortPasswordName = (name: string): boolean => SHORT_PASSWORD_NAME.test(name)

function credentialValueSpan(
  input: string,
  start: number
): { end: number; quoteSize: number; closed: boolean } {
  const escaped = input[start] === '\\' && /["']/.test(input[start + 1] ?? '')
  const quote = input[start + (escaped ? 1 : 0)]
  if (quote !== '"' && quote !== "'") {
    let end = start
    while (end < input.length && !/\s/.test(input[end]!)) {
      end++
    }
    return { end, quoteSize: 0, closed: false }
  }
  const quoteSize = escaped ? 2 : 1
  QUOTED_LINE.lastIndex = start
  if (!escaped && QUOTED_LINE.test(input)) {
    return { end: QUOTED_LINE.lastIndex, quoteSize, closed: true }
  }
  let end = start + quoteSize
  while (end < input.length && !LINE_END.test(input[end]!)) {
    let slashes = 0
    while (input[end] === '\\') {
      slashes++
      end++
    }
    if (input[end] === quote && (escaped ? slashes % 4 === 1 : slashes % 2 === 0)) {
      return { end: end + 1, quoteSize, closed: true }
    }
    if (end < input.length && !LINE_END.test(input[end]!)) {
      end++
    }
  }
  return { end, quoteSize, closed: false }
}

const independentLabel = (label: string, name: string) =>
  isCredentialName(name) ||
  isShortPasswordName(name) ||
  (ENV_LABEL.test(label) && !LINE_END.test(label))

// Leave a new, independently protected line to its own matcher. Otherwise cover nested labels too.
export function wrappedValueStart(
  input: string,
  start: number,
  independent: (label: string, name: string) => boolean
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
      if (!name && !wrapped && LINE_END.test(next[0])) {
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

export function redactCredentialAssignments(
  input: string,
  isCredential: (name: string, valueStart: number) => boolean = isCredentialName
): string {
  const parts: string[] = []
  let copiedThrough = 0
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
    const valueStart = wrappedValueStart(input, start, independentLabel)
    if (valueStart === undefined) {
      nextLabelAt = start
      continue
    }
    const span = credentialValueSpan(input, valueStart)
    const quote = input.slice(valueStart, valueStart + span.quoteSize)
    const env = ENV_LABEL.test(match[0]) && !LINE_END.test(match[0])
    const separated = !span.quoteSize && input[span.end - 1] === ','
    const envMarker = env && (separated || input.slice(start, span.end) === '[redacted:env-value]')
    // Keep .env markers and adjacent fields stable on the next pass.
    const preserveLabel =
      env ||
      !BARE_CREDENTIAL_NAME.test(match[1]!) ||
      (match.index === nextLabelAt &&
        (ENV_LABEL.test(match[0]) || (span.end < input.length && !LINE_END.test(input[span.end]!))))
    // Keep the standalone Bearer rule from taking "BEARER =" before the environment pass.
    const label = preserveLabel ? match[0].replace(/(\bBearer)\s+=/i, '$1=') + quote : ''
    parts.push(
      input.slice(copiedThrough, match.index),
      label,
      envMarker ? '[redacted:env-value]' : '[redacted:labeled-kv]',
      preserveLabel && span.closed ? quote : ''
    )
    copiedThrough = span.end
    CREDENTIAL_ASSIGNMENT.lastIndex = span.end
  }
  if (parts.length === 0) {
    return input
  }
  parts.push(input.slice(copiedThrough))
  return parts.join('')
}
