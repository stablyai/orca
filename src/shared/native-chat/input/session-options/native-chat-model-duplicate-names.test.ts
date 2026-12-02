import { describe, expect, it } from 'vitest'
import { nativeChatModelDuplicateNameDetails } from './native-chat-model-duplicate-names'
import {
  nativeChatModelSearchIndex,
  nativeChatModelSearchMatcher
} from './native-chat-model-search'

const choices = [
  { value: 'anthropic/claude-sonnet-5-5', label: 'Claude Sonnet 5.5', description: 'anthropic' },
  { value: 'openrouter/claude-sonnet-5-5', label: 'Claude Sonnet 5.5', description: 'openrouter' },
  { value: 'bedrock/claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
  { value: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', description: 'OpenAI' }
]

describe('nativeChatModelDuplicateNameDetails', () => {
  it('names the provider only on rows that share a name', () => {
    const details = nativeChatModelDuplicateNameDetails(choices, (choice) => choice.label)
    expect([...details]).toEqual([
      ['anthropic/claude-sonnet-5-5', 'anthropic'],
      ['openrouter/claude-sonnet-5-5', 'openrouter'],
      ['bedrock/claude-sonnet-5-5', 'bedrock/claude-sonnet-5-5']
    ])
  })

  it('makes a search match the provider only where the row shows it', () => {
    const details = nativeChatModelDuplicateNameDetails(choices, (choice) => choice.label)
    const index = nativeChatModelSearchIndex(choices, (choice) => [
      choice.label,
      details.get(choice.value) ?? ''
    ])
    const matches = nativeChatModelSearchMatcher('openrouter')!
    expect(
      choices.filter((choice) => matches(index.get(choice.value) ?? '')).map((c) => c.value)
    ).toEqual(['openrouter/claude-sonnet-5-5'])
    const sol = nativeChatModelSearchMatcher('sol OpenAI')!
    expect(choices.filter((choice) => sol(index.get(choice.value) ?? ''))).toEqual([])
  })
})
