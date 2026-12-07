import { describe, expect, it } from 'vitest'
import { baseModelId, labelFromModelId, withoutClaudeVendor } from './model-id-label'

describe('model-id-label', () => {
  it('strips trailing bracketed window suffixes even with surrounding whitespace', () => {
    expect(baseModelId('claude-opus-4-6[1m] ')).toBe('claude-opus-4-6')
    expect(baseModelId('  Claude-Opus-4-6 [1m]  ')).toBe('claude-opus-4-6')
    expect(baseModelId('claude-sonnet-4-6[1m]')).toBe('claude-sonnet-4-6')
  })

  it('formats context-window suffixes and dotted versions cleanly when input has surrounding whitespace', () => {
    expect(labelFromModelId(' claude-opus-4-6[1m] ')).toBe('Claude Opus 4.6 (1M context)')
    expect(labelFromModelId('grok-4-1-fast')).toBe('Grok 4.1 Fast')
    expect(labelFromModelId('gpt-5-4-preview-05-20')).toBe('GPT 5.4 Preview 05 20')
    expect(withoutClaudeVendor('Claude Opus 4.6')).toBe('Opus 4.6')
    expect(withoutClaudeVendor('Claude 3.5 Sonnet')).toBe('Claude 3.5 Sonnet')
  })
})
