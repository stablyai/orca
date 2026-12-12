import { REPO_COLORS, normalizeRepoBadgeColor } from '../../repository/appearance/repo-badge-color'

/** Named row colors: the project badge palette without its neutral "automatic" swatch. */
export const WORKSPACE_ROW_COLOR_PRESETS = [
  { id: 'red', color: REPO_COLORS[1] },
  { id: 'orange', color: REPO_COLORS[2] },
  { id: 'yellow', color: REPO_COLORS[3] },
  { id: 'green', color: REPO_COLORS[4] },
  { id: 'teal', color: REPO_COLORS[5] },
  { id: 'purple', color: REPO_COLORS[6] },
  { id: 'pink', color: REPO_COLORS[7] }
] as const

export type WorkspaceRowColorPresetId = (typeof WORKSPACE_ROW_COLOR_PRESETS)[number]['id']

export const WORKSPACE_ROW_COLOR_PATTERN = /^#[0-9a-f]{6}$/

/** The stored form: lowercase `#rrggbb`, or undefined when the row has no color. */
export function normalizeWorkspaceRowColor(value: unknown): string | undefined {
  const normalized = normalizeRepoBadgeColor(value)
  return normalized && WORKSPACE_ROW_COLOR_PATTERN.test(normalized) ? normalized : undefined
}

/** Reads `--color`: a preset name, a hex color, or `none`. Returns '' to clear, null when unrecognized. */
export function parseWorkspaceRowColorInput(input: string): string | null {
  const value = input.trim().toLowerCase()
  if (value === 'none') {
    return ''
  }
  const preset = WORKSPACE_ROW_COLOR_PRESETS.find((entry) => entry.id === value)
  if (preset) {
    return preset.color
  }
  // Why: hex needs its `#`, so a word like `bad` or `faded` is refused instead of read as a color.
  return value.startsWith('#') ? (normalizeWorkspaceRowColor(value) ?? null) : null
}

/** `{ rowColor }` when `value` is a usable row color, else `{}`; for rows built field by field. */
export function workspaceRowColorField(value: unknown): { rowColor?: string } {
  const rowColor = normalizeWorkspaceRowColor(value)
  return rowColor ? { rowColor } : {}
}
