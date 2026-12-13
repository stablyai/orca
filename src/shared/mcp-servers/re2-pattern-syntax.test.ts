import { describe, expect, it } from 'vitest'
import { isRe2CompatiblePattern } from './re2-pattern-syntax'

// Expected verdicts are Go 1.27 regexp.Compile results.
describe('isRe2CompatiblePattern', () => {
  it('accepts patterns Go compiles', () => {
    for (const pattern of [
      '',
      '^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$',
      '(?P<name>a)(?<id>\\d+)',
      '(?i)abc(?-s:.)(?)',
      '\\012\\0\\x41\\x{10FFFF}\\_\\/\\Q(?=\\E',
      '[]a][^]x][\\d-z][(?=]',
      '^*\\b+a*?b{2}?',
      'a{1000}(?:[a-z]{1,10}){1,100}((a{2}){0}){1000}',
      '\\pL\\p{^Lu}\\P{Any}[\\p{Nd}\\pZ]',
      '^\\p{Han}+$',
      '[\\p{Greek}\\p{Latin}\\P{Cyrillic}]\\p{^Arabic}',
      '[[:alpha:][:^digit:]-][[:]'
    ]) {
      expect(isRe2CompatiblePattern(pattern), pattern).toBe(true)
    }
  })

  it('rejects patterns Go cannot compile', () => {
    for (const pattern of [
      '^(?!\\.\\.?$)',
      '(?=a)',
      '(?<=a)b',
      '(?<!a)b',
      '(a)\\1',
      '\\8',
      '\\k<a>',
      '\\u0041',
      '\\cA',
      '\\Z',
      '\\x4',
      '\\x{110000}',
      '[\\b]',
      '[a-\\d]',
      '(?>a)',
      '(?P=name)',
      '(?<na-me>a)',
      'a++',
      '*a',
      'a{1001}',
      '(?:[a-z0-9-]{1,63}\\.){1,127}',
      '(a',
      'a)',
      '[a',
      '^(\\p{Extended_Pictographic}|\\p{Emoji_Component})+$',
      '\\p{Script=Greek}',
      '\\P{0}',
      '\\pX',
      '[\\p{Foo}]',
      '[[:foo:]]',
      '[[:alpha:]'
    ]) {
      expect(isRe2CompatiblePattern(pattern), pattern).toBe(false)
    }
  })

  it('accepts the Unicode class names Go 1.25+ resolves, which agy uses', () => {
    for (const pattern of [
      '\\p{Letter}+',
      '\\p{Chakma}',
      '\\p{Sidetic}',
      '[\\p{greek}\\p{Lowercase_Letter}]',
      '\\pl\\p{^lowercase-letter}\\p{Old Italic}',
      '\\p{Cn}\\p{LC}\\p{Assigned}\\p{ascii}\\p{cntrl}'
    ]) {
      expect(isRe2CompatiblePattern(pattern), pattern).toBe(true)
    }
  })

  it('rejects Unicode class names Go does not have', () => {
    for (const pattern of ['\\p{\u212Aatakana}', '\\p{_}', '\\p{}', '\\pu', '\\p{Alpha}']) {
      expect(isRe2CompatiblePattern(pattern), pattern).toBe(false)
    }
  })
})
