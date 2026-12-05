export type ParsedFileLinkLocation = {
  pathText: string
  line: number | null
  column: number | null
}

export type LineHashLocation = { line: number; column: number | null }

/** Parses `#L10`, `#L10C5`, or a `#L10-L20` / `#L10-20` / `#L10C5-L20C2` range (opened at its first line). */
export function parseLineHashFragment(hash: string): LineHashLocation | null {
  const trimmed = hash.startsWith('#') ? hash.slice(1) : hash
  const match = /^L(\d+)(?:C(\d+))?(?:-L?\d+(?:C\d+)?)?$/i.exec(trimmed)
  if (!match) {
    return null
  }
  return {
    line: Number(match[1]),
    column: match[2] ? Number(match[2]) : null
  }
}

export function parseFileLinkLocation(value: string): ParsedFileLinkLocation | null {
  const match = /^(.*?)(?::(\d+))?(?::(\d+))?$/.exec(value)
  const pathText = match?.[1]
  if (!pathText) {
    return null
  }
  // Why: pylint prints 0-based columns (`mod.py:1:0`); a 0 position must not hide the path.
  const line = Number(match[2] ?? 0) || null
  const column = line === null ? null : Number(match[3] ?? 0) || null
  return { pathText, line, column }
}

/** Inverse of `parseFileLinkLocation`: `path`, `path:line`, or `path:line:column`. */
export function formatFileLinkLocation(location: {
  pathText: string
  line: number | null
  column?: number | null
}): string {
  if (location.line === null) {
    return location.pathText
  }
  const column = location.column == null ? '' : `:${location.column}`
  return `${location.pathText}:${location.line}${column}`
}
