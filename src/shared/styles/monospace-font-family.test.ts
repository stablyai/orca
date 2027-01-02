import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildFontFamily } from './monospace-font-family'

const LATIN_AND_SYMBOLS =
  '"SF Mono", "Menlo", "Monaco", "Cascadia Mono", "Consolas", "DejaVu Sans Mono", "Liberation Mono", "Orca Nerd Font Symbols", "Symbols Nerd Font Mono", "MesloLGS Nerd Font", "JetBrainsMono Nerd Font", "Hack Nerd Font"'

const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'
const WIN_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
const LINUX_UA = 'Mozilla/5.0 (X11; Linux x86_64)'

function stubClient(
  userAgent: string,
  locales: readonly string[] = ['en-US'],
  options: { language?: string; documentLang?: string } = {}
): void {
  vi.stubGlobal('navigator', {
    userAgent,
    languages: locales,
    language: options.language ?? locales[0] ?? ''
  })
  if (options.documentLang !== undefined) {
    vi.stubGlobal('document', { documentElement: { lang: options.documentLang } })
  }
}

describe('buildFontFamily', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('appends only the current OS CJK fallbacks after Latin and symbol fonts', () => {
    stubClient(MAC_UA, ['en-US'])
    const mac = buildFontFamily('')
    expect(mac).toBe(
      `${LATIN_AND_SYMBOLS}, "PingFang SC", "Hiragino Sans", "Hiragino Kaku Gothic ProN", "PingFang TC", "PingFang HK", "Apple SD Gothic Neo", monospace`
    )
    expect(mac).not.toContain('Malgun Gothic')
    expect(mac).not.toContain('Noto Sans')

    stubClient(WIN_UA, ['en-US'])
    const win = buildFontFamily('')
    expect(win).toBe(
      `${LATIN_AND_SYMBOLS}, "Microsoft YaHei", "Yu Gothic", "Meiryo", "Microsoft JhengHei", "Malgun Gothic", monospace`
    )
    expect(win).not.toContain('PingFang')
    expect(win).not.toContain('Noto Sans')

    stubClient(LINUX_UA, ['en-US'])
    const linux = buildFontFamily('')
    expect(linux).toBe(
      `${LATIN_AND_SYMBOLS}, "Noto Sans Mono CJK SC", "Noto Sans CJK SC", "Sarasa Mono SC", "WenQuanYi Zen Hei Mono", "Noto Sans Mono CJK JP", "Noto Sans CJK JP", "Sarasa Mono J", "Noto Sans Mono CJK TC", "Noto Sans CJK TC", "Sarasa Mono TC", "Noto Sans Mono CJK KR", "Noto Sans CJK KR", "D2Coding", "NanumGothicCoding", "Sarasa Mono K", monospace`
    )
    expect(linux).not.toContain('PingFang')
    expect(linux).not.toContain('Malgun Gothic')
  })

  it('orders OS CJK fallbacks by the first CJK locale and ignores look-alike language prefixes', () => {
    stubClient(WIN_UA, ['ko-KR', 'en-US'])
    expect(buildFontFamily('')).toBe(
      `${LATIN_AND_SYMBOLS}, "Malgun Gothic", "Microsoft YaHei", "Yu Gothic", "Meiryo", "Microsoft JhengHei", monospace`
    )

    stubClient(MAC_UA, ['en-US', 'ja-JP'])
    expect(buildFontFamily('')).toBe(
      `${LATIN_AND_SYMBOLS}, "Hiragino Sans", "Hiragino Kaku Gothic ProN", "PingFang SC", "PingFang TC", "PingFang HK", "Apple SD Gothic Neo", monospace`
    )

    stubClient(MAC_UA, [], { language: 'zh_TW' })
    expect(buildFontFamily('')).toBe(
      `${LATIN_AND_SYMBOLS}, "PingFang TC", "PingFang HK", "PingFang SC", "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Apple SD Gothic Neo", monospace`
    )

    stubClient(MAC_UA, ['zh-Hans-HK'])
    expect(buildFontFamily('')).toContain(`${LATIN_AND_SYMBOLS}, "PingFang SC",`)

    stubClient(LINUX_UA, ['kok', 'jv', 'jav', 'zha'])
    expect(buildFontFamily('')).toContain(`${LATIN_AND_SYMBOLS}, "Noto Sans Mono CJK SC",`)
  })

  it('prefers a CJK documentElement.lang over navigator locales while falling through from English', () => {
    stubClient(MAC_UA, ['en-US'], { documentLang: 'ja' })
    expect(buildFontFamily('')).toContain(
      `${LATIN_AND_SYMBOLS}, "Hiragino Sans", "Hiragino Kaku Gothic ProN",`
    )

    stubClient(WIN_UA, ['ko-KR', 'en-US'], { documentLang: 'en' })
    expect(buildFontFamily('')).toContain(`${LATIN_AND_SYMBOLS}, "Malgun Gothic",`)
  })

  it('quotes custom single fonts, deduplicates listed Latin and CJK fallbacks, and preserves plugin fallbacks', () => {
    stubClient(MAC_UA, ['ko-KR'])
    const macKoFallbacks = `${LATIN_AND_SYMBOLS}, "Apple SD Gothic Neo", "PingFang SC", "Hiragino Sans", "Hiragino Kaku Gothic ProN", "PingFang TC", "PingFang HK", monospace`

    expect(buildFontFamily('JetBrains Mono')).toBe(`"JetBrains Mono", ${macKoFallbacks}`)
    expect(buildFontFamily('menlo')).toBe(`"menlo", ${macKoFallbacks.replace('"Menlo", ', '')}`)
    expect(buildFontFamily('  ')).toBe(macKoFallbacks)
    expect(buildFontFamily('Menlo (acme.fonts)')).toBe(`"Menlo (acme.fonts)", ${macKoFallbacks}`)
    expect(buildFontFamily('Apple SD Gothic Neo')).toBe(
      `"Apple SD Gothic Neo", ${macKoFallbacks.replace('"Apple SD Gothic Neo", ', '')}`
    )
    expect(buildFontFamily('monospace')).toBe(
      `"monospace", ${macKoFallbacks.replace(', monospace', '')}`
    )
  })

  it('parses comma-separated font lists without duplicating Latin, CJK, or generic fallbacks', () => {
    stubClient(WIN_UA, ['ko-KR'])
    const winKoFallbacks = `${LATIN_AND_SYMBOLS}, "Malgun Gothic", "Microsoft YaHei", "Yu Gothic", "Meiryo", "Microsoft JhengHei", monospace`

    expect(buildFontFamily('Cascadia Mono, Malgun Gothic')).toBe(
      `"Cascadia Mono", "Malgun Gothic", ${winKoFallbacks
        .replace('"Cascadia Mono", ', '')
        .replace('"Malgun Gothic", ', '')}`
    )
    expect(buildFontFamily(`"Cascadia Mono", 'D2Coding' ,, monospace`)).toBe(
      `"Cascadia Mono", "D2Coding", monospace, ${winKoFallbacks
        .replace('"Cascadia Mono", ', '')
        .replace(', monospace', '')}`
    )
    expect(buildFontFamily('D2Coding", "Consolas')).toBe(
      `"D2Coding", "Consolas", ${winKoFallbacks.replace('"Consolas", ', '')}`
    )
  })
})
