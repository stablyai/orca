import { isPluginFontFamilyName } from '../plugins/contributions/plugin-font-contribution'
import { buildFontFamilyList, prepareFontFallbacks, splitFontFamilyList } from './font-family-list'
import type { FontFallback } from './font-family-list'

export const BUNDLED_SYMBOLS_FONT_FAMILY = 'Orca Nerd Font Symbols'

// Cross-platform monospace chain: browsers skip fonts absent on the current OS, so listing all is safe.
// Nerd Fonts come last to cover PUA glyphs (U+E000–U+F8FF) from OMP/Powerline that standard monospace fonts lack.
const MONO_FONTS = [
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
  'Hack Nerd Font'
] as const

// Why: none of the Latin monos carry CJK, so `monospace` resolved Han to a serif face on Windows (SimSun).
const CJK_FONTS = [
  'Sarasa Mono SC',
  'Noto Sans Mono CJK SC',
  'Microsoft YaHei UI',
  'PingFang SC',
  'Noto Sans CJK SC'
] as const

const FALLBACKS = prepareFontFallbacks([...MONO_FONTS, 'monospace'])
/** Chat code surfaces name CJK faces; terminals keep their configured stack (#58476). */
const CHAT_FALLBACKS = prepareFontFallbacks([...MONO_FONTS, ...CJK_FONTS, 'monospace'])

function buildWith(
  fontFamily: string,
  fallbacks: readonly FontFallback[],
  deferMonoKeyword = false
): string {
  const families = splitFontFamilyList(fontFamily)
  if (families.length > 1) {
    return buildFontFamilyList(families, fallbacks, deferMonoKeyword)
  }
  // Why: a single family is quoted as typed, keyword or not, and drops each fallback its name contains.
  const family = families[0] ?? ''
  const parts = family ? [`"${family}"`] : []
  const lowerFamily = family.toLowerCase()
  // Why: a plugin family such as "Menlo (acme.fonts)" is never a fallback, so it must keep all of them.
  const isPluginFamily = isPluginFontFamilyName(family)
  for (const fallback of fallbacks) {
    if (isPluginFamily || !lowerFamily.includes(fallback.lower)) {
      parts.push(fallback.quoted)
    }
  }
  return parts.join(', ')
}

export function buildFontFamily(fontFamily: string): string {
  return buildWith(fontFamily, FALLBACKS)
}

export function buildChatFontFamily(fontFamily: string): string {
  return buildWith(fontFamily, CHAT_FALLBACKS, true)
}
