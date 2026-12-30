import { normalizeGitHubLabelColor } from '../work-items/label-colors'

const PROJECT_OPTION_HEX: Record<string, string> = {
  GRAY: '#8b949e',
  RED: '#f85149',
  ORANGE: '#db6d28',
  YELLOW: '#d29922',
  GREEN: '#3fb950',
  BLUE: '#58a6ff',
  PURPLE: '#bc8cff',
  PINK: '#db61a2'
}

/** The `#rrggbb` of a GitHub project option name (`RED`) or a label's hex color; undefined for anything else. */
export function githubProjectOptionHex(color: string | null | undefined): string | undefined {
  const named = color ? PROJECT_OPTION_HEX[color.toUpperCase()] : undefined
  const hex = named ? undefined : normalizeGitHubLabelColor(color)
  return named ?? (hex && `#${hex}`)
}
