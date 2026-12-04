import { describe, expect, it } from 'vitest'
import { nativeChatUsesPromptSuggestionFallback } from '../../../native-chat/settings/native-chat-appearance-settings'
import {
  buildPromptSuggestionPrompt,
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
    expect(sanitizeGeneratedPromptSuggestion('NONE')).toBeNull()
    expect(sanitizeGeneratedPromptSuggestion('   ')).toBeNull()
  })
})
