import { describe, expect, it } from 'vitest'
import type { SessionOptionValue } from '../../../native-chat/input/native-chat-session-options'
import { buildNativeChatSessionOptionCommand } from '../../../native-chat/input/session-options/native-chat-session-option-commands'
import { createNativeChatSessionOptionRecord } from '../../../native-chat/input/session-options/native-chat-session-option-state'
import { CURSOR_SESSION_OPTION_CATALOG } from './agent-session-option-catalog-gemini-cursor'

function compose(modelId: string, values: Record<string, SessionOptionValue>): string | undefined {
  return CURSOR_SESSION_OPTION_CATALOG.composeModelValue?.(modelId, values)
}

describe('CURSOR_SESSION_OPTION_CATALOG.composeModelValue', () => {
  it('omits the effort suffix for the empty effort sentinel', () => {
    expect(compose('gpt-5.4', { effort: '', fastMode: true })).toBe('gpt-5.4-fast')
    expect(compose('gpt-5.4', { effort: '', fastMode: false })).toBe('gpt-5.4')
    expect(compose('gpt-5.4', { effort: 'extra-high', fastMode: false })).toBe('gpt-5.4-xhigh')
  })

  it('does not infer -thinking on claude models from the empty effort sentinel', () => {
    expect(compose('claude-sonnet-4-6', { effort: '', fastMode: false })).toBe('claude-sonnet-4-6')
    expect(compose('claude-sonnet-4-6', { effort: '', fastMode: true })).toBe(
      'claude-sonnet-4-6-thinking-fast'
    )
  })

  it('builds a valid /model command when toggling fastMode on an unlisted model', () => {
    const options = CURSOR_SESSION_OPTION_CATALOG.unknownModelOptions ?? []
    expect(
      buildNativeChatSessionOptionCommand({
        optionId: 'fastMode',
        value: true,
        apply: { composedIntoModel: true },
        modelId: 'gpt-5.4',
        catalog: CURSOR_SESSION_OPTION_CATALOG,
        models: [{ id: 'gpt-5.4', label: 'GPT-5.4', options }],
        record: createNativeChatSessionOptionRecord('cursor')
      })
    ).toBe('/model gpt-5.4-fast')
  })

  it('prefixes cursor- only on suffixed Grok 4.6/4.5 ids, matching `cursor-agent models`', () => {
    expect(compose('grok-4.6', {})).toBe('grok-4.6')
    expect(compose('grok-4.6', { effort: 'high', fastMode: false })).toBe('cursor-grok-4.6-high')
    expect(compose('grok-4.5', { effort: 'medium', fastMode: true })).toBe(
      'cursor-grok-4.5-medium-fast'
    )
    // Newer Grok stays unprefixed, matching `cursor-agent models`.
    expect(compose('grok-4.7', { effort: 'high', fastMode: false })).toBe('grok-4.7-high')
    // Full CLI variants pass through unchanged.
    expect(compose('cursor-grok-4.6-high', { effort: 'low', fastMode: false })).toBe(
      'cursor-grok-4.6-high'
    )
  })
})
