import { describe, expect, it } from 'vitest'
import { nativeChatUsesPromptSuggestionFallback } from '../../../native-chat/settings/native-chat-appearance-settings'
import {
  buildPromptSuggestionPrompt,
  hasPromptSuggestionModelOverride,
  PROMPT_SUGGESTION_TASK_INSTRUCTION,
  renderPromptSuggestionPrompt,
  sanitizeGeneratedPromptSuggestion
} from './prompt-suggestion-generation'

describe('prompt suggestion generation and opt-in gate', () => {
  it('stays opt-in by default and respects the top-level prompt suggestions switch', () => {
    expect(nativeChatUsesPromptSuggestionFallback({})).toBe(false)
    expect(
      nativeChatUsesPromptSuggestionFallback({
        nativeChatPromptSuggestions: true,
        nativeChatPromptSuggestionsFallback: false
      })
    ).toBe(false)
    expect(
      nativeChatUsesPromptSuggestionFallback({
        nativeChatPromptSuggestions: false,
        nativeChatPromptSuggestionsFallback: true
      })
    ).toBe(false)
    expect(
      nativeChatUsesPromptSuggestionFallback({
        nativeChatPromptSuggestionsFallback: true
      })
    ).toBe(true)
  })

  it('renders template variables safely with last user and assistant turn context', () => {
    const prompt = renderPromptSuggestionPrompt(
      {
        lastUserPrompt: 'Add retries to upload',
        lastAssistantMessage: 'Added exponential backoff in uploader.ts and 2 unit tests.'
      },
      {
        commandInputTemplate: 'Context:\n{lastUserPrompt}\n->\n{lastAssistantMessage}'
      }
    )

    expect(prompt).toContain('Add retries to upload')
    expect(prompt).toContain('Added exponential backoff in uploader.ts and 2 unit tests.')
    expect(prompt.trimEnd().endsWith(PROMPT_SUGGESTION_TASK_INSTRUCTION)).toBe(true)

    const extended = renderPromptSuggestionPrompt(
      {
        lastUserPrompt: 'Run build',
        lastAssistantMessage: 'Build succeeded cleanly.'
      },
      {
        commandInputTemplate: '{basePrompt}\nUse Chinese.',
        customPrompt: 'Prefer short verification steps.'
      }
    )
    expect(extended).toContain('Prefer short verification steps.')
    expect(extended).toContain('Use Chinese.')
    expect(extended.trimEnd().endsWith(PROMPT_SUGGESTION_TASK_INSTRUCTION)).toBe(true)

    expect(
      buildPromptSuggestionPrompt({
        lastUserPrompt: 'Run build',
        lastAssistantMessage: 'Build succeeded cleanly.'
      })
    ).toContain('Do not edit files')
  })

  it('sanitizes thinking tags, quotes, and prefixes, and rejects empty sentinels', () => {
    expect(
      sanitizeGeneratedPromptSuggestion('<think>hmm</think>\n"Run the integration suite"')
    ).toBe('Run the integration suite')
    expect(sanitizeGeneratedPromptSuggestion('Suggestion: Verify dark mode contrast')).toBe(
      'Verify dark mode contrast'
    )
    expect(sanitizeGeneratedPromptSuggestion('- `Check error handling`')).toBe(
      'Check error handling'
    )
    expect(sanitizeGeneratedPromptSuggestion('"Suggestion: Run the tests"')).toBe('Run the tests')
    expect(sanitizeGeneratedPromptSuggestion('"Suggestion: NONE"')).toBeNull()
    expect(
      sanitizeGeneratedPromptSuggestion('Suggestion: <think>check the tests</think>')
    ).toBeNull()
    expect(sanitizeGeneratedPromptSuggestion('NONE')).toBeNull()
    expect(sanitizeGeneratedPromptSuggestion('   ')).toBeNull()
    expect(hasPromptSuggestionModelOverride(undefined)).toBe(false)
    expect(hasPromptSuggestionModelOverride({})).toBe(false)
    expect(hasPromptSuggestionModelOverride({ selectedModelByAgent: { claude: 'haiku' } })).toBe(
      true
    )
    expect(hasPromptSuggestionModelOverride({ selectedThinkingByModel: { haiku: 'low' } })).toBe(
      true
    )
  })
})
