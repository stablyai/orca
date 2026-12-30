// Only skip recognizable diagnostics. A quoted or bare value may legitimately wrap after its label.
export const NEXT_LINE = String.raw`[^\S\r\n\u2028\u2029]*[\r\n\u2028\u2029]\s*`
export const NEXT_DIAGNOSTIC = String.raw`${NEXT_LINE}(?:Error:[ \t]+|at[ \t]+\S+[ \t]+\()`
const CREDENTIAL_ASSIGNMENT = new RegExp(
  String.raw`(?<![\w-])(?:\\?["'])?([\w-]+)(?:\\?["'])?\s*[:=](?!${NEXT_DIAGNOSTIC})\s*`,
  'g'
)
// An assignment that opens its line. `=` cannot start its value, so base64 padding is not one.
// Quotes must close around the name: `"secret=a b"` is the outer label's value.
const LINE_ASSIGNMENT =
  /(?<=[\r\n\u2028\u2029][^\S\r\n\u2028\u2029]*)(\\?["']|)([\w-]+)\1[^\S\r\n\u2028\u2029]*[:=][^\S\r\n\u2028\u2029]*(?=[^\s=]|[\r\n\u2028\u2029]\s*[^\s=])/y
const LINE_START_MARKER =
  /(?<=[\r\n\u2028\u2029][^\S\r\n\u2028\u2029]*)(["']?)\[redacted:[\w-]+\]\1[^\S\r\n\u2028\u2029]*(?=[\r\n\u2028\u2029]|(?![\s\S]))/y
const CREDENTIAL_NAME =
  /(?:apikey|token|secret|password|bearer|authorization|privkey|privatekey|secretkey)$/i
const BARE_CREDENTIAL_NAME = /^(?:api[-_]?key|token|secret|password|bearer|authorization)$/i
// Upper case only, so names such as first_pass and old_pwd stay readable.
const SHORT_PASSWORD_NAME = /_(?:PASS|PWD|PASSWD|passwd)$/
const SHORT_PASSWORD_LABEL = /_(?:PASS|PWD|passwd)/
const ENV_LABEL = /^[A-Z_][A-Z0-9_]*\s*=/
const AUTH_SCHEME = /(?:Basic|Bearer|Token)[^\S\r\n\u2028\u2029]+/iy
const LINE_END = /[\r\n\u2028\u2029]/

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
    AUTH_SCHEME.lastIndex = start
    let end = AUTH_SCHEME.test(input) ? AUTH_SCHEME.lastIndex : start
    while (end < input.length && !/\s/.test(input[end]!)) {
      end++
    }
    return { end, quoteSize: 0, closed: false }
  }
  const quoteSize = escaped ? 2 : 1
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

/** Whether an empty credential is followed by a line that is redacted as an assignment of its own.
 *  Any other text on that line may be the credential's value. */
function startsRedactedAssignment(input: string, start: number): boolean {
  LINE_ASSIGNMENT.lastIndex = start
  const next = LINE_ASSIGNMENT.exec(input)
  return (
    next !== null &&
    (isCredentialName(next[2]!) ||
      isShortPasswordName(next[2]!) ||
      (ENV_LABEL.test(next[0]) && !LINE_END.test(input[LINE_ASSIGNMENT.lastIndex]!)))
  )
}

function startsLineMarker(input: string, start: number): boolean {
  LINE_START_MARKER.lastIndex = start
  return LINE_START_MARKER.test(input)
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
    if (!isCredential(match[1]!, start) || startsLineMarker(input, start)) {
      continue
    }
    if (startsRedactedAssignment(input, start)) {
      nextLabelAt = start
      continue
    }
    const span = credentialValueSpan(input, start)
    const quote = input.slice(start, start + span.quoteSize)
    // A marker followed by more fields cannot stand alone on the next pass.
    const preserveLabel =
      !BARE_CREDENTIAL_NAME.test(match[1]!) ||
      (match.index === nextLabelAt && span.end < input.length && !LINE_END.test(input[span.end]!))
    parts.push(
      input.slice(copiedThrough, match.index),
      preserveLabel ? input.slice(match.index, start) + quote : '',
      '[redacted:labeled-kv]',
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
