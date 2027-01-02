import { describe, expect, it } from 'vitest'
import {
  LARK_GROUP_REGEX_MAX_PATTERN_LENGTH,
  matchesLarkGroupRegex,
  runCompiledLarkGroupRegex,
  validateLarkGroupRegexPattern
} from './lark-group-regex-matcher'

describe('Feishu / Lark safe bounded group regex matcher', () => {
  it('matches Chinese text, anchors, alternation, classes, and case-insensitive literals', () => {
    expect(matchesLarkGroupRegex('^(告警|故障|oncall\\b)', '告警：线上 500 超时')).toBe(true)
    expect(matchesLarkGroupRegex('^(告警|故障|oncall\\b)', 'ONCALL check staging')).toBe(true)
    expect(matchesLarkGroupRegex('^(告警|故障|oncall\\b)', 'oncalling someone')).toBe(false)
    expect(matchesLarkGroupRegex('^(告警|故障|oncall\\b)', '今日无告警')).toBe(false)
    expect(matchesLarkGroupRegex('处理完成$', '发版处理完成')).toBe(true)
    expect(matchesLarkGroupRegex('处理完成$', '处理完成啦')).toBe(false)
    expect(matchesLarkGroupRegex('^P[0-2][:：]\\s*\\S+', 'p1：数据库主从延迟')).toBe(true)
    expect(matchesLarkGroupRegex('^[\\u4e00-\\u9fff]{2,4}\\s+日报$', '研发 日报')).toBe(true)
    expect(matchesLarkGroupRegex('^[\\u4e00-\\u9fff]{2,4}\\s+日报$', 'a 日报')).toBe(false)
    expect(matchesLarkGroupRegex('^\\s*(?:紧急|重要)?告警\\s*[:：]', '  紧急告警：CPU 99%')).toBe(
      true
    )
    expect(matchesLarkGroupRegex('\\bsev[12]\\b', 'new SEV1 ticket')).toBe(true)
    expect(matchesLarkGroupRegex('\\bsev[12]\\b', 'mysev10')).toBe(false)

    // Surrogate-pair \uD83D\uDE00 escapes combine into one supplementary code point (literals and classes).
    expect(matchesLarkGroupRegex('^\\uD83D\\uDE00$', '😀')).toBe(true)
    expect(matchesLarkGroupRegex('^[\\uD83D\\uDE00]$', '😀')).toBe(true)
    expect(matchesLarkGroupRegex('^\\u{1F600}$', '😀')).toBe(true)

    // Symmetric Unicode case equivalence across literals, singleton classes, and ranges.
    expect(matchesLarkGroupRegex('^Σ$', 'ς')).toBe(true)
    expect(matchesLarkGroupRegex('^[Σ]$', 'ς')).toBe(true)
    expect(matchesLarkGroupRegex('^K$', 'k')).toBe(true)
    expect(matchesLarkGroupRegex('^[K]$', 'k')).toBe(true)
    expect(matchesLarkGroupRegex('^ſ$', 's')).toBe(true)
    expect(matchesLarkGroupRegex('^[ſ]$', 's')).toBe(true)
    expect(matchesLarkGroupRegex('^[A-Z]$', 'K')).toBe(true)
    expect(matchesLarkGroupRegex('^[A-Z]$', 'ſ')).toBe(true)
    expect(matchesLarkGroupRegex('^ı$', 'I')).toBe(false)
    expect(matchesLarkGroupRegex('^[ı]$', 'I')).toBe(false)

    // Escaped braces after a quantifier remain valid literal braces.
    expect(matchesLarkGroupRegex('^a+\\{3\\}$', 'aa{3}')).toBe(true)
  })

  it('rejects empty, overlong, invalid-syntax, unsupported, empty-matching, and ReDoS patterns', () => {
    expect(validateLarkGroupRegexPattern('   ')).toEqual({ ok: false, code: 'empty' })
    expect(
      validateLarkGroupRegexPattern('a'.repeat(LARK_GROUP_REGEX_MAX_PATTERN_LENGTH + 1))
    ).toEqual({ ok: false, code: 'too_long' })

    for (const badSyntax of [
      '(unclosed',
      '[z-a]',
      'a{3,1}',
      '*leading',
      'a++',
      'a{2}{3}',
      'a+{2}',
      'a*{1,3}',
      'trail\\',
      '[]',
      'a\nb'
    ]) {
      expect(validateLarkGroupRegexPattern(badSyntax)).toEqual({
        ok: false,
        code: 'invalid_syntax'
      })
    }

    for (const unsupported of [
      '(?=foo)bar',
      '(?!foo)bar',
      '(?<=foo)bar',
      '(?<!foo)bar',
      '(?<g>a)',
      '(?i:a)',
      '(a)\\1',
      '\\k<a>'
    ]) {
      expect(validateLarkGroupRegexPattern(unsupported)).toEqual({
        ok: false,
        code: 'unsupported_feature'
      })
    }

    for (const matchesEmpty of ['.*', '^$', '告警|', '|告警', 'a*', '(?:foo)?']) {
      expect(validateLarkGroupRegexPattern(matchesEmpty)).toEqual({
        ok: false,
        code: 'matches_empty'
      })
    }

    // Classic catastrophic-backtracking & state-blowup shapes must be rejected upfront.
    for (const unsafe of [
      '(a+)+$',
      '([a-zA-Z]+)*$',
      '(a|aa)+$',
      '(a|ab)+',
      '(.*a){20}',
      '.*.*.*foo',
      'a{65}',
      '(?:a){200}'
    ]) {
      expect(validateLarkGroupRegexPattern(unsafe)).toEqual({
        ok: false,
        code: 'unsafe_pattern'
      })
      // Hand-corrupted persisted unsafe patterns must also fail closed at match time.
      expect(matchesLarkGroupRegex(unsafe, `${'a'.repeat(5_000)}!`)).toBe(false)
    }
  })

  it('enforces deterministic step and code-point budgets without false $ anchor matches on truncation', () => {
    const compiled = validateLarkGroupRegexPattern('^a+b$')
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) {
      throw new Error('expected valid pattern')
    }
    const aborted = runCompiledLarkGroupRegex(compiled.compiled, `${'a'.repeat(500)}b`, {
      maxSteps: 50
    })
    expect(aborted).toEqual({ matched: false, aborted: true })

    // Truncating before the end of input must not allow `$` to match mid-string.
    const truncated = runCompiledLarkGroupRegex(compiled.compiled, 'aaaabXXXX', {
      maxCodePoints: 5
    })
    expect(truncated).toEqual({ matched: false, aborted: false })

    // Scan-limit truncation must inspect lookahead instead of inventing a false \b or \B boundary.
    const wb = validateLarkGroupRegexPattern('oncall\\b')
    const nwb = validateLarkGroupRegexPattern('oncall\\B')
    expect(wb.ok && nwb.ok).toBe(true)
    if (wb.ok && nwb.ok) {
      expect(matchesLarkGroupRegex('oncall\\b', `${'x'.repeat(4_090)}oncalling`)).toBe(false)
      expect(matchesLarkGroupRegex('oncall\\b', `${'x'.repeat(4_090)}oncall!`)).toBe(true)
      expect(matchesLarkGroupRegex('oncall\\B', `${'x'.repeat(4_090)}oncalling`)).toBe(true)
      expect(matchesLarkGroupRegex('oncall\\B', `${'x'.repeat(4_090)}oncall!`)).toBe(false)
    }
  })
})
