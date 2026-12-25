import { describe, expect, it } from 'vitest'
import { claudeModelListing } from '../../../agent-session/options/model-catalog/claude-model-list.test-fixture'
import { getCommitMessageAgentSpec } from './commit-message-agent-spec'
import { parseClaudeModels, withOpenAiThinking } from './commit-message-model-parsers'

describe('parseClaudeModels', () => {
  it('preserves isDefault on the model resolved by Claude default entry', () => {
    const models = parseClaudeModels(
      claudeModelListing([
        {
          value: 'default',
          displayName: 'Default (recommended)',
          resolvedModel: 'claude-sonnet-5'
        },
        { value: 'claude-opus-5-5', displayName: 'Claude Opus 5.5' },
        { value: 'claude-sonnet-5', displayName: 'Claude Sonnet 5' }
      ])
    )

    expect(models.map((model) => [model.id, model.isDefault])).toEqual([
      ['claude-opus-5-5', undefined],
      ['claude-sonnet-5', true]
    ])
  })
})

describe('OpenAI effort levels', () => {
  it('lists them only where the model has them and the agent can send them', () => {
    const listedEfforts = (agentId: 'opencode' | 'cursor' | 'jcode', modelId: string) => {
      const discovery = getCommitMessageAgentSpec(agentId)?.modelDiscovery
      const models = discovery && 'parse' in discovery ? discovery.parse(modelId) : []
      return models.map((model) => model.thinkingLevels?.map((level) => level.id))
    }

    expect(listedEfforts('opencode', 'opencode-go/gpt-6-luna')).toEqual([
      ['low', 'medium', 'high', 'xhigh']
    ])
    expect(listedEfforts('opencode', 'azure/gpt-35-turbo')).toEqual([undefined])
    expect(listedEfforts('cursor', 'gpt-5.3-codex-high')).toEqual([undefined])
    expect(listedEfforts('jcode', 'gpt-6-luna')).toEqual([undefined])
  })

  it('sends none for a GPT-6 model until the user picks one', () => {
    expect(withOpenAiThinking('abacus/gpt-6-luna').defaultThinkingLevel).toBeUndefined()
    expect(withOpenAiThinking('openai/gpt-5.5').defaultThinkingLevel).toBe('low')
  })
})
