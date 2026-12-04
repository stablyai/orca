export const FILE_URL_PREFIX = /^file:\/\//i
export const WSL_FILE_URL = /^file:\/\/wsl(?:\$|\.localhost)(?:[\\/]|$)/i

const FILE_URL_LOCAL_PREFIX = /^file:\/\/(?:localhost)?(?:\/(?=[A-Za-z]:))?/i

function decodeFilePath(value: string): string {
  if (!value.includes('%')) {
    return value
  }
  try {
    const decoded = decodeURIComponent(value)
    return /[\r\n]/.test(decoded) ? value : decoded
  } catch {
    return value
  }
}

/** Extracts a readable filesystem path from a `file://` URL, leaving plain paths untouched. */
export function displayPathOf(target: string): string {
  if (!FILE_URL_PREFIX.test(target)) {
    return target
  }
  const stripped = target.replace(FILE_URL_LOCAL_PREFIX, (match) =>
    match.length === 'file://'.length && !target.slice(match.length).startsWith('/') ? '//' : ''
  )
  return decodeFilePath(stripped)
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
