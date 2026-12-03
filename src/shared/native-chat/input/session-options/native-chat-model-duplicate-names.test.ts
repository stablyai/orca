import { describe, expect, it } from 'vitest'
import { nativeChatModelDuplicateNameDetails } from './native-chat-model-duplicate-names'
import {
  nativeChatModelSearchIndex,
  nativeChatModelSearchMatcher
} from './native-chat-model-search'

const choices = [
  { value: 'a/claude-sonnet-5-5', label: 'Claude Sonnet 5.5', description: 'Anthropic' },
  { value: 'or/claude-sonnet-5-5', label: 'Claude Sonnet 5.5', description: 'OpenRouter' },
  { value: 'bedrock/claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
  { value: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', description: 'OpenAI' }
]

describe('nativeChatModelDuplicateNameDetails', () => {
  it('names the provider only on rows that share a name', () => {
    const details = nativeChatModelDuplicateNameDetails(choices, (choice) => choice.label)
    expect([...details]).toEqual([
      ['a/claude-sonnet-5-5', 'Anthropic'],
      ['or/claude-sonnet-5-5', 'OpenRouter'],
      ['bedrock/claude-sonnet-5-5', 'bedrock/claude-sonnet-5-5']
    ])
  })

  it('uses the model id when same-name rows share a description', () => {
    const shared = [
      { value: 'or/deepseek-r1', label: 'DeepSeek R1', description: 'OpenRouter' },
      { value: 'or/deepseek-r1:free', label: 'DeepSeek R1', description: 'OpenRouter' },
      { value: 'ds/deepseek-r1', label: 'DeepSeek R1', description: 'DeepSeek' }
    ]
    expect([...nativeChatModelDuplicateNameDetails(shared, (choice) => choice.label)]).toEqual([
      ['or/deepseek-r1', 'or/deepseek-r1'],
      ['or/deepseek-r1:free', 'or/deepseek-r1:free'],
      ['ds/deepseek-r1', 'DeepSeek']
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
    ).toEqual(['or/claude-sonnet-5-5'])
    const sol = nativeChatModelSearchMatcher('sol OpenAI')!
    expect(choices.filter((choice) => sol(index.get(choice.value) ?? ''))).toEqual([])
  })
})
