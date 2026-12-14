import { describe, expect, it } from 'vitest'
import { claudeModelListing } from '../../../agent-session/options/model-catalog/claude-model-list.test-fixture'
import { parseClaudeModels } from './commit-message-model-parsers'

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
