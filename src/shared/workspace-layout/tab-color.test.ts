import { describe, expect, it } from 'vitest'
import {
  BotTabColorUpdateSchema,
  TAB_COLOR_PRESETS,
  TabColorSchema,
  normalizeTabColor,
  parseTabColorInput,
  resolveEffectiveTabColor,
  resolveTabColorPresentation
} from './tab-color'

describe('normalizeTabColor', () => {
  it('accepts preset and arbitrary 6-digit hex colors and normalizes casing', () => {
    for (const preset of TAB_COLOR_PRESETS) {
      expect(normalizeTabColor(preset)).toBe(preset)
    }
    expect(normalizeTabColor('#3b82f6')).toBe('#3b82f6')
    expect(normalizeTabColor('#FF6600')).toBe('#ff6600')
    expect(normalizeTabColor('#0A1b2C')).toBe('#0a1b2c')
  })

  it('expands 3-digit shorthand hex to lowercase 6-digit hex', () => {
    expect(normalizeTabColor('#ABC')).toBe('#aabbcc')
    expect(normalizeTabColor('#f0a')).toBe('#ff00aa')
    expect(normalizeTabColor('#000')).toBe('#000000')
    expect(normalizeTabColor('#FFF')).toBe('#ffffff')
  })

  it.each([
    'red',
    'blue',
    '#12345',
    '#1234',
    '#1234567',
    '#12345678',
    '#gggggg',
    '3b82f6',
    'abc',
    'rgb(0,0,0)',
    'rgba(0, 0, 0, 1)',
    'hsl(120, 100%, 50%)',
    'url(javascript:alert(1))',
    'var(--accent)',
    '#fff; background: red',
    '"#ffffff"',
    "'#ffffff'",
    ' #3b82f6',
    '#3b82f6 ',
    '#3b 82f6',
    '',
    '   ',
    null,
    undefined,
    123,
    {}
  ])('rejects invalid tab color %j', (invalid) => {
    expect(normalizeTabColor(invalid)).toBeNull()
  })
})

describe('parseTabColorInput', () => {
  it('accepts trimmed hex inputs with or without leading hash', () => {
    expect(parseTabColorInput('  #FF6600  ')).toBe('#ff6600')
    expect(parseTabColorInput('3b82f6')).toBe('#3b82f6')
    expect(parseTabColorInput('ABC')).toBe('#aabbcc')
    expect(parseTabColorInput('#abc')).toBe('#aabbcc')
  })

  it.each([
    '',
    '   ',
    'red',
    '#12345',
    'rgb(0,0,0)',
    'var(--tab-active)',
    '#fff; background: red',
    'url(https://evil.example)'
  ])('rejects invalid user input %j', (invalid) => {
    expect(parseTabColorInput(invalid)).toBeNull()
  })
})

describe('tab color Zod schemas', () => {
  it('normalizes valid hex in TabColorSchema and rejects invalid values', () => {
    expect(TabColorSchema.parse('#ABC')).toBe('#aabbcc')
    expect(TabColorSchema.parse('#FF6600')).toBe('#ff6600')
    expect(TabColorSchema.safeParse('red').success).toBe(false)
    expect(TabColorSchema.safeParse('#12345').success).toBe(false)
    expect(TabColorSchema.safeParse('rgb(0,0,0)').success).toBe(false)
    expect(TabColorSchema.safeParse('#fff; background: red').success).toBe(false)
    expect(TabColorSchema.safeParse('').success).toBe(false)
  })

  it('allows null and empty string to clear in BotTabColorUpdateSchema while rejecting invalid values', () => {
    expect(BotTabColorUpdateSchema.parse(null)).toBeNull()
    expect(BotTabColorUpdateSchema.parse('')).toBeNull()
    expect(BotTabColorUpdateSchema.parse('#ABC')).toBe('#aabbcc')
    expect(BotTabColorUpdateSchema.parse('#FF6600')).toBe('#ff6600')
    expect(BotTabColorUpdateSchema.safeParse('   ').success).toBe(false)
    expect(BotTabColorUpdateSchema.safeParse('red').success).toBe(false)
    expect(BotTabColorUpdateSchema.safeParse('#fff; background: red').success).toBe(false)
  })
})

describe('resolveEffectiveTabColor', () => {
  it('follows strict precedence: explicit tab color > bot default tabColor > theme tokens', () => {
    // Explicit override beats bot default.
    expect(resolveEffectiveTabColor('#22C55E', '#ff6600')).toEqual({
      color: '#22c55e',
      source: 'tab'
    })
    // Uncolored bot chat (Home Chat or side chat) inherits bot default.
    expect(resolveEffectiveTabColor(null, '#FF6600')).toEqual({
      color: '#ff6600',
      source: 'bot'
    })
    expect(resolveEffectiveTabColor(undefined, '#ABC')).toEqual({
      color: '#aabbcc',
      source: 'bot'
    })
    // Clearing bot default falls back to theme tokens.
    expect(resolveEffectiveTabColor(null, null)).toEqual({
      color: undefined,
      source: 'theme'
    })
    // Non-bot tabs ignore bot default and resolve from explicit tab color or theme.
    expect(resolveEffectiveTabColor(null)).toEqual({
      color: undefined,
      source: 'theme'
    })
    expect(resolveEffectiveTabColor('#3b82f6')).toEqual({
      color: '#3b82f6',
      source: 'tab'
    })
  })

  it('ignores invalid colors safely so unvalidated strings never reach CSS styles', () => {
    expect(resolveEffectiveTabColor('#fff; background: red', '#14b8a6')).toEqual({
      color: '#14b8a6',
      source: 'bot'
    })
    expect(resolveEffectiveTabColor('rgb(0,0,0)', 'url(javascript:alert(1))')).toEqual({
      color: undefined,
      source: 'theme'
    })
  })
})

describe('resolveTabColorPresentation', () => {
  it('rejects unvalidated or CSS-injectable strings', () => {
    expect(resolveTabColorPresentation('red')).toBeNull()
    expect(resolveTabColorPresentation('#fff; background: red')).toBeNull()
    expect(resolveTabColorPresentation('var(--destructive)')).toBeNull()
    expect(resolveTabColorPresentation(null)).toBeNull()
    expect(resolveTabColorPresentation(undefined)).toBeNull()
  })

  it('adds dark contrast border for very light hexes and light contrast border for very dark hexes', () => {
    const white = resolveTabColorPresentation('#FFF')
    expect(white).not.toBeNull()
    expect(white?.hex).toBe('#ffffff')
    expect(white?.contrastTone).toBe('dark')
    expect(white?.dotBorderColor).toBeDefined()
    expect(white?.dotStyle.backgroundColor).toBe('#ffffff')
    expect(white?.dotStyle.boxShadow).toContain(white?.dotBorderColor ?? '')

    const black = resolveTabColorPresentation('#000000')
    expect(black).not.toBeNull()
    expect(black?.hex).toBe('#000000')
    expect(black?.contrastTone).toBe('light')
    expect(black?.dotBorderColor).toBeDefined()
    expect(black?.dotStyle.backgroundColor).toBe('#000000')
    expect(black?.dotStyle.boxShadow).toContain(black?.dotBorderColor ?? '')

    const mid = resolveTabColorPresentation('#3B82F6')
    expect(mid).not.toBeNull()
    expect(mid?.hex).toBe('#3b82f6')
    expect(mid?.dotBorderColor).toBeUndefined()
    expect(mid?.dotStyle).toEqual({ backgroundColor: '#3b82f6' })
  })
})
