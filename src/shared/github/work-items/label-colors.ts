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
      labelColors[name] = color
    }
  }
  return labelColors ? { labels, labelColors } : { labels }
}

export function normalizeGitHubLabelList(items: readonly GitHubLabelListItem[]): {
  labels: string[]
  labelColors: Record<string, string>
} {
  const labels: string[] = []
  const labelColors: Record<string, string> = {}
  for (const item of items) {
    if (typeof item === 'string') {
      if (item) {
        labels.push(item)
      }
      continue
    }
    if (item && typeof item.name === 'string' && item.name) {
      labels.push(item.name)
      const color = normalizeGitHubLabelColor(item.color)
      if (color) {
        labelColors[item.name] = color
      }
    }
  }
  return { labels, labelColors }
}
