/** A `file:` URL, also in the short forms `file:/Users/ada` and `file:C:/Users/ada`. */
export const FILE_URL_PREFIX = /^file:(?=\/|[A-Za-z]:[\\/]|~|\$HOME)/i

const SHORT_FILE_URL = /^file:(?!\/\/)/i
const FILE_AUTHORITY_PREFIX = /^file:\/\//i
const LOCAL_FILE_URL = /^file:\/\/(?:localhost(?=\/|$))?(?=\/|$)/i
const DECODED_LOCALHOST_AUTHORITY = /^\/\/localhost(?=\/|$)/i
const LEADING_DRIVE_SLASH = /^\/(?=[A-Za-z]:)/

function decodePercentSequences(value: string): string {
  if (!value.includes('%')) {
    return value
  }
  try {
    return decodeURIComponent(value)
  } catch {
    return value.replace(/%[0-9a-fA-F]{2}/g, (seq) => {
      try {
        return decodeURIComponent(seq)
      } catch {
        return seq
      }
    })
  }
}

/** Keeps line breaks escaped so single-line display text cannot inject newlines. */
export function escapeDisplayLineBreaks(path: string): string {
  return path.replace(/\r/g, '%0D').replace(/\n/g, '%0A')
}

/** Keeps decoded backticks encoded when inserting into an existing code span or fenced block. */
export function escapeCodeBackticks(path: string): string {
  return path.replace(/`/g, '%60')
}

/** Fully decoded filesystem path from a `file://` URL, used for root classification. */
export function decodedPathOf(target: string): string {
  if (!FILE_URL_PREFIX.test(target)) {
    return target
  }
  if (SHORT_FILE_URL.test(target)) {
    return decodePercentSequences(target.replace(SHORT_FILE_URL, '')).replace(
      LEADING_DRIVE_SLASH,
      ''
    )
  }
  if (LOCAL_FILE_URL.test(target)) {
    const decoded = decodePercentSequences(target.replace(LOCAL_FILE_URL, ''))
    return decoded.replace(LEADING_DRIVE_SLASH, '')
  }
  const decoded = decodePercentSequences(target.replace(FILE_AUTHORITY_PREFIX, '//'))
  if (DECODED_LOCALHOST_AUTHORITY.test(decoded)) {
    return decoded.replace(DECODED_LOCALHOST_AUTHORITY, '').replace(LEADING_DRIVE_SLASH, '')
  }
  return decoded
}

/** Splits raw `?query`/`#fragment` before decoding so encoded `%23`/`%3F` stay inside path segments. */
export function splitFileUrlParts(target: string): { path: string; suffix: string } {
  const match = /[?#]/.exec(target)
  if (!match) {
    return { path: decodedPathOf(target), suffix: '' }
  }
  return {
    path: decodedPathOf(target.slice(0, match.index)),
    suffix: target.slice(match.index)
  }
}

export function mapFileUrlSuffix(
  suffix: string,
  mapComponent: (decoded: string, raw: string) => string
): string {
  const map = (raw: string): string => mapComponent(decodePercentSequences(raw), raw)
  if (!suffix.startsWith('?')) {
    return suffix ? `#${map(suffix.slice(1))}` : ''
  }
  const fragmentStart = suffix.indexOf('#')
  const query = suffix.slice(1, fragmentStart === -1 ? undefined : fragmentStart)
  const safeQuery = query
    .split('&')
    .map((parameter) => {
      const separator = parameter.indexOf('=')
      return separator === -1
        ? map(parameter)
        : `${map(parameter.slice(0, separator))}=${map(parameter.slice(separator + 1))}`
    })
    .join('&')
  const fragment = fragmentStart === -1 ? '' : `#${map(suffix.slice(fragmentStart + 1))}`
  return `?${safeQuery}${fragment}`
}

function basenameOfPath(path: string): string {
  const withoutFragment = path.replace(/#[^#]*$/, '')
  return withoutFragment.split(/[\\/]+/).findLast(Boolean) ?? path
}

function formatInlinePath(path: string, wrapCode: boolean, isFileUrl: boolean): string {
  if (!wrapCode) {
    return isFileUrl ? escapeCodeBackticks(path) : path
  }
  return path.includes('`') || /[\r\n]/.test(path) ? path : `\`${path}\``
}

/** Renders a `file://` or folded home link for Slack so the path stays visible instead of dropping. */
export function formatLocalReference(
  path: string,
  rawLabel?: string,
  options?: { rawTarget?: string; wrapCode?: boolean }
): string {
  const wrapCode = options?.wrapCode ?? true
  const isFileUrl = options?.rawTarget !== undefined && FILE_URL_PREFIX.test(options.rawTarget)
  const codePath = formatInlinePath(path, wrapCode, isFileUrl)
  const label = rawLabel?.trim() ?? ''
  if (!label) {
    return codePath
  }
  const plainLabel = label.replace(/^`+|`+$/g, '').trim()
  if (
    !plainLabel ||
    plainLabel === path ||
    plainLabel === options?.rawTarget ||
    plainLabel === basenameOfPath(path)
  ) {
    return codePath
  }
  return `${label} (${codePath})`
}
