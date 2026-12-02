import { isPluginFontFamilyName } from '../plugins/contributions/plugin-font-contribution'
import { buildFontFamilyList, prepareFontFallbacks, splitFontFamilyList } from './font-family-list'

export const BUNDLED_SYMBOLS_FONT_FAMILY = 'Orca Nerd Font Symbols'

// Cross-platform monospace chain: browsers skip fonts absent on the current OS, so listing all is safe.
// Nerd Fonts come last to cover PUA glyphs (U+E000–U+F8FF) from OMP/Powerline that standard monospace fonts lack.
const FALLBACK_FONTS = [
  'SF Mono',
  'Menlo',
  'Monaco',
  'Cascadia Mono',
  'Consolas',
  'DejaVu Sans Mono',
  'Liberation Mono',
  BUNDLED_SYMBOLS_FONT_FAMILY,
  'Symbols Nerd Font Mono',
  'MesloLGS Nerd Font',
  'JetBrainsMono Nerd Font',
  'Hack Nerd Font',
  'monospace'
] as const

const FALLBACKS = prepareFontFallbacks(FALLBACK_FONTS)

// Nerd Font "Mono" variants clamp glyph advances to one cell, causing wide CJK glyphs to overlap in DOM layout.
const NERD_FONT_MONO_RE =
  /(?:nerd[\s_-]*font(?:[\s_-]*complete)?[\s_-]*mono|(?:^|[\s_-])nf[\s_-]+mono|(?:^|[\s_-])nfm)(?=$|[\s_(-])/i
const COMPACT_NF_MONO_RE = /[A-Za-z0-9](?:NF[\s_-]+Mono|NFM)(?=$|[\s_(-])/

function isNerdFontMonoFamily(fontFamily: string): boolean {
  const family = fontFamily.trim()
  return family.length > 0 && (NERD_FONT_MONO_RE.test(family) || COMPACT_NF_MONO_RE.test(family))
}

/** Removes Nerd Font "Mono" entries from an inherited terminal stack, returning null when none were present. */
export function stripNerdFontMonoFromStack(fontFamily: string): string | null {
  const families = splitFontFamilyList(fontFamily)
  const safe = families.filter((family) => !isNerdFontMonoFamily(family))
  if (safe.length === families.length) {
    return null
  }
  return safe.length === 0 ? buildFontFamily('') : buildFontFamilyList(safe, FALLBACKS)
}

export function buildFontFamily(fontFamily: string): string {
  const families = splitFontFamilyList(fontFamily)
  if (families.length > 1) {
    return buildFontFamilyList(families, FALLBACKS)
  }
  // Why: a single family is quoted as typed, keyword or not, and drops each fallback its name contains.
  const family = families[0] ?? ''
  const parts = family ? [`"${family}"`] : []
  const lowerFamily = family.toLowerCase()
  // Why: a plugin family such as "Menlo (acme.fonts)" is never a fallback, so it must keep all of them.
  const isPluginFamily = isPluginFontFamilyName(family)
  for (const fallback of FALLBACKS) {
    if (isPluginFamily || !lowerFamily.includes(fallback.lower)) {
      parts.push(fallback.quoted)
    }
  }
  return parts.join(', ')
}
