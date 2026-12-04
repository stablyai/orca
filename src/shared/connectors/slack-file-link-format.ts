export const FILE_URL_PREFIX = /^file:\/\//i
export const WSL_FILE_URL = /^file:\/\/wsl(?:\$|\.localhost)(?:[\\/]|$)/i

const LOCAL_FILE_URL = /^file:\/\/(?:localhost(?=\/|$))?(?=\/|$)/i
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

/** Fully decoded filesystem path from a `file://` URL, used for private-root classification. */
export function decodedPathOf(target: string): string {
  if (!FILE_URL_PREFIX.test(target)) {
    return target
  }
  if (LOCAL_FILE_URL.test(target)) {
    const decoded = decodePercentSequences(target.replace(LOCAL_FILE_URL, ''))
    return decoded.replace(LEADING_DRIVE_SLASH, '')
  }
  return decodePercentSequences(target.replace(FILE_URL_PREFIX, '//'))
}

/** Extracts a readable single-line filesystem path from a `file://` URL, keeping line breaks escaped. */
export function displayPathOf(target: string): string {
  if (!FILE_URL_PREFIX.test(target)) {
    return target
  }
  return decodedPathOf(target).replace(/\r/g, '%0D').replace(/\n/g, '%0A')
}

function basenameOfPath(path: string): string {
  const withoutFragment = path.replace(/#[^#]*$/, '')
  return withoutFragment.split(/[\\/]+/).findLast(Boolean) ?? path
}

function formatInlinePath(path: string): string {
  return path.includes('`') || /[\r\n]/.test(path) ? path : `\`${path}\``
}

/** Renders a `file://` or local link for Slack so the full path stays visible instead of dropping. */
export function formatLocalReference(
  target: string,
  rawLabel?: string,
  transformPath?: (path: string) => string
): string {
  const rawPath = displayPathOf(target)
  const path = transformPath ? transformPath(rawPath) : rawPath
  const codePath = formatInlinePath(path)
  const label = rawLabel?.trim() ?? ''
  if (!label) {
    return codePath
  }
  const plainLabel = label.replace(/^`+|`+$/g, '').trim()
  if (
    !plainLabel ||
    plainLabel === path ||
    plainLabel === target ||
    plainLabel === basenameOfPath(path)
  ) {
    return codePath
  }
  return `${label} (${codePath})`
}
