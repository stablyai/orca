import { getCurrentLocalPlatform } from '../execution-host/execution-host'
import { isPluginFontFamilyName } from '../plugins/contributions/plugin-font-contribution'
import { buildFontFamilyList, prepareFontFallbacks, splitFontFamilyList } from './font-family-list'

export const BUNDLED_SYMBOLS_FONT_FAMILY = 'Orca Nerd Font Symbols'

// Cross-platform monospace chain: browsers skip fonts absent on the current OS, so listing all is safe.
const LATIN_MONOSPACE_FONTS = [
  'SF Mono',
  'Menlo',
  'Monaco',
  'Cascadia Mono',
  'Consolas',
  'DejaVu Sans Mono',
  'Liberation Mono'
] as const

// Nerd Fonts come after Latin fonts to cover PUA glyphs (U+E000–U+F8FF) from OMP/Powerline that standard monospace fonts lack.
const SYMBOL_FONTS = [
  BUNDLED_SYMBOLS_FONT_FAMILY,
  'Symbols Nerd Font Mono',
  'MesloLGS Nerd Font',
  'JetBrainsMono Nerd Font',
  'Hack Nerd Font'
] as const

type CjkScript = 'ko' | 'ja' | 'zh-Hans' | 'zh-Hant'
type CjkFontPlatform = 'darwin' | 'win32' | 'linux'

// Split per OS so cross-installed faces (e.g. Office fonts on macOS) cannot override the native CJK font.
const CJK_FONTS: Record<CjkFontPlatform, Record<CjkScript, readonly string[]>> = {
  darwin: {
    ko: ['Apple SD Gothic Neo'],
    ja: ['Hiragino Sans', 'Hiragino Kaku Gothic ProN'],
    'zh-Hans': ['PingFang SC'],
    'zh-Hant': ['PingFang TC', 'PingFang HK']
  },
  win32: {
    ko: ['Malgun Gothic'],
    ja: ['Yu Gothic', 'Meiryo'],
    'zh-Hans': ['Microsoft YaHei'],
    'zh-Hant': ['Microsoft JhengHei']
  },
  linux: {
    ko: [
      'Noto Sans Mono CJK KR',
      'Noto Sans CJK KR',
      'D2Coding',
      'NanumGothicCoding',
      'Sarasa Mono K'
    ],
    ja: ['Noto Sans Mono CJK JP', 'Noto Sans CJK JP', 'Sarasa Mono J'],
    'zh-Hans': [
      'Noto Sans Mono CJK SC',
      'Noto Sans CJK SC',
      'Sarasa Mono SC',
      'WenQuanYi Zen Hei Mono'
    ],
    'zh-Hant': ['Noto Sans Mono CJK TC', 'Noto Sans CJK TC', 'Sarasa Mono TC']
  }
}

// SC first without a CJK locale for the largest Han repertoire; Hangul still hits the KR face on macOS/Windows.
const DEFAULT_CJK_ORDER: readonly CjkScript[] = ['zh-Hans', 'ja', 'zh-Hant', 'ko']

function resolvePreferredCjkScript(locales: readonly string[]): CjkScript | null {
  for (const locale of locales) {
    const tag = locale.trim().toLowerCase().replaceAll('_', '-')
    if (!tag) {
      continue
    }
    const parts = tag.split('-')
    const lang = parts[0]
    if (lang === 'ko') {
      return 'ko'
    }
    if (lang === 'ja') {
      return 'ja'
    }
    if (lang === 'zh') {
      const extIndex = parts.findIndex((part, index) => index > 0 && part.length === 1)
      const subtags = extIndex === -1 ? parts.slice(1) : parts.slice(1, extIndex)
      if (subtags.includes('hans')) {
        return 'zh-Hans'
      }
      return subtags.some(
        (part) => part === 'hant' || part === 'tw' || part === 'hk' || part === 'mo'
      )
        ? 'zh-Hant'
        : 'zh-Hans'
    }
  }
  return null
}

function readProperty(target: unknown, key: string): unknown {
  return typeof target === 'object' && target !== null ? Reflect.get(target, key) : undefined
}

function readPreferredLocales(): readonly string[] {
  const locales: string[] = []
  const documentLang = readProperty(
    readProperty(Reflect.get(globalThis, 'document'), 'documentElement'),
    'lang'
  )
  if (typeof documentLang === 'string' && documentLang.trim()) {
    locales.push(documentLang)
  }
  const nav = Reflect.get(globalThis, 'navigator')
  const languages = readProperty(nav, 'languages')
  if (Array.isArray(languages)) {
    for (const language of languages) {
      if (typeof language === 'string') {
        locales.push(language)
      }
    }
  }
  const language = readProperty(nav, 'language')
  if (typeof language === 'string' && language) {
    locales.push(language)
  }
  return locales
}

type PreparedFallbacks = ReturnType<typeof prepareFontFallbacks>

const FALLBACK_CACHE = new Map<string, PreparedFallbacks>()

// Place CJK faces after symbol fonts so existing Latin and Nerd Font glyphs keep their faces.
function resolveFallbacks(): PreparedFallbacks {
  const rawPlatform = getCurrentLocalPlatform()
  const platform: CjkFontPlatform =
    rawPlatform === 'darwin' || rawPlatform === 'win32' ? rawPlatform : 'linux'
  const preferred = resolvePreferredCjkScript(readPreferredLocales())
  const cacheKey = `${platform}:${preferred ?? 'default'}`
  const cached = FALLBACK_CACHE.get(cacheKey)
  if (cached) {
    return cached
  }
  const order = preferred
    ? [preferred, ...DEFAULT_CJK_ORDER.filter((script) => script !== preferred)]
    : DEFAULT_CJK_ORDER
  const cjkFonts = order.flatMap((script) => CJK_FONTS[platform][script])
  const prepared = prepareFontFallbacks([
    ...LATIN_MONOSPACE_FONTS,
    ...SYMBOL_FONTS,
    ...cjkFonts,
    'monospace'
  ])
  FALLBACK_CACHE.set(cacheKey, prepared)
  return prepared
}

export function buildFontFamily(fontFamily: string): string {
  const fallbacks = resolveFallbacks()
  const families = splitFontFamilyList(fontFamily)
  if (families.length > 1) {
    return buildFontFamilyList(families, fallbacks)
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
