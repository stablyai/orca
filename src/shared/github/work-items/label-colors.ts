const HEX_COLOR_RE = /^[0-9a-fA-F]{6}$/

export type GitHubLabelEntry = {
  name: string
  color?: string
}

export type GitHubLabelListItem = string | GitHubLabelEntry

/** Normalize a GitHub hex color to a bare 6-digit hex string; return undefined for empty or invalid values. */
export function normalizeGitHubLabelColor(color: unknown): string | undefined {
  if (typeof color !== 'string') {
    return undefined
  }
  const trimmed = color.trim()
  const hex = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed
  return HEX_COLOR_RE.test(hex) ? hex : undefined
}

/** Assign a label color as an own data property so names like `__proto__` never mutate prototypes. */
export function setGitHubLabelColor(
  target: Record<string, string>,
  name: string,
  color: string
): void {
  Object.defineProperty(target, name, {
    value: color,
    enumerable: true,
    writable: true,
    configurable: true
  })
}

/** Read a label color from own properties only so names like `__proto__` or `toString` never inherit non-strings. */
export function getGitHubLabelColor(
  labelColors: Readonly<Record<string, string>> | undefined,
  name: string
): string | undefined {
  if (!labelColors || !Object.hasOwn(labelColors, name)) {
    return undefined
  }
  const value = labelColors[name]
  return typeof value === 'string' ? value : undefined
}

/** Resolve the first valid own-property color across ordered sources (e.g. item colors, then repo labels). */
export function resolveGitHubLabelColor(
  name: string,
  ...sources: (Readonly<Record<string, string>> | undefined)[]
): string | undefined {
  for (const source of sources) {
    const color = getGitHubLabelColor(source, name)
    if (color !== undefined) {
      return color
    }
  }
  return undefined
}

/** Merge two label-color maps using own properties only; returns undefined when both are empty. */
export function mergeGitHubLabelColors(
  base: Readonly<Record<string, string>> | undefined,
  override: Readonly<Record<string, string>> | undefined
): Record<string, string> | undefined {
  if (!base && !override) {
    return undefined
  }
  let merged: Record<string, string> | undefined
  for (const source of [base, override]) {
    if (!source) {
      continue
    }
    for (const [name, color] of Object.entries(source)) {
      if (typeof color === 'string' && color) {
        merged ??= {}
        setGitHubLabelColor(merged, name, color)
      }
    }
  }
  return merged
}

function readLabelFields(entry: unknown): { name?: unknown; color?: unknown } | null {
  if (typeof entry !== 'object' || entry === null) {
    return null
  }
  const name = 'name' in entry ? entry.name : undefined
  const color = 'color' in entry ? entry.color : undefined
  return { name, color }
}

export function extractGitHubLabelData(rawLabels: unknown): {
  labels: string[]
  labelColors?: Record<string, string>
} {
  if (!Array.isArray(rawLabels)) {
    return { labels: [] }
  }
  const labels: string[] = []
  let labelColors: Record<string, string> | undefined
  for (const entry of rawLabels) {
    const raw = readLabelFields(entry)
    if (!raw) {
      continue
    }
    const name = typeof raw.name === 'string' ? raw.name : String(raw.name ?? '')
    if (!name) {
      continue
    }
    labels.push(name)
    const color = normalizeGitHubLabelColor(raw.color)
    if (color) {
      labelColors ??= {}
      setGitHubLabelColor(labelColors, name, color)
    }
  }
  return labelColors ? { labels, labelColors } : { labels }
}

export function toGitHubLabelEntries(items: readonly GitHubLabelListItem[]): GitHubLabelEntry[] {
  const entries: GitHubLabelEntry[] = []
  for (const item of items) {
    if (typeof item === 'string') {
      if (item) {
        entries.push({ name: item })
      }
      continue
    }
    if (item && typeof item.name === 'string' && item.name) {
      const color = normalizeGitHubLabelColor(item.color)
      entries.push(color ? { name: item.name, color } : { name: item.name })
    }
  }
  return entries
}

export function splitGitHubLabelEntries(entries: readonly GitHubLabelEntry[]): {
  labels: string[]
  labelColors: Record<string, string>
} {
  const labels: string[] = []
  const labelColors: Record<string, string> = {}
  for (const entry of entries) {
    if (!entry.name) {
      continue
    }
    labels.push(entry.name)
    const color = normalizeGitHubLabelColor(entry.color)
    if (color) {
      setGitHubLabelColor(labelColors, entry.name, color)
    }
  }
  return { labels, labelColors }
}

export function normalizeGitHubLabelList(items: readonly GitHubLabelListItem[]): {
  labels: string[]
  labelColors: Record<string, string>
} {
  return splitGitHubLabelEntries(toGitHubLabelEntries(items))
}
