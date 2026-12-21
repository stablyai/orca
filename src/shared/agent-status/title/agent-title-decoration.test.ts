import { describe, expect, it } from 'vitest'
import { stripLeadingAgentTitleDecoration } from './agent-title-decoration'

describe('stripLeadingAgentTitleDecoration', () => {
  it('strips spinner glyphs after a pipe prefix and leaves other text byte-identical', () => {
    expect(stripLeadingAgentTitleDecoration('ZC | ⠋ Thinking')).toBe('ZC | Thinking')
    expect(stripLeadingAgentTitleDecoration('ZC | ⠙ Fix tests |')).toBe('ZC | Fix tests |')
    expect(stripLeadingAgentTitleDecoration('ZC | Fix tests |')).toBe('ZC | Fix tests |')
    expect(stripLeadingAgentTitleDecoration('ZC | * glob')).toBe('ZC | * glob')
  })
})
