import {
  DEFAULT_REPO_BADGE_COLOR,
  normalizeRepoBadgeColor
} from '../repository/appearance/repo-badge-color'
import { contrastRatio, hexChannels, toHex } from './color-contrast'

export type SolidMarkColors = { background: string; foreground: string }

const MIN_SOLID_TEXT_CONTRAST = 4.5
// Worst-case sidebar surfaces a tile sits on: --worktree-sidebar-accent.
const MARK_SURFACES = { dark: [53, 53, 53], light: [234, 234, 234] }
const WHITE = [255, 255, 255]
const BLACK = [0, 0, 0]

/**
 * Solid fill plus a letter color that clears WCAG AA against it. The surface color keeps the letter
 * looking knocked out of the tile; white and black are fallbacks for hues it cannot contrast with.
 */
export function solidMarkColors(color: unknown, scheme: 'light' | 'dark'): SolidMarkColors {
  const background = normalizeRepoBadgeColor(color) ?? DEFAULT_REPO_BADGE_COLOR
  const channels = hexChannels(background)
  const foreground = [MARK_SURFACES[scheme], WHITE, BLACK].find(
    (candidate) => contrastRatio(candidate, channels) >= MIN_SOLID_TEXT_CONTRAST
  )
  return { background, foreground: toHex(foreground ?? WHITE) }
}
