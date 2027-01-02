import { describe, expect, it } from 'vitest'
import type { CommitMessageModel } from '../source-control/ai/generation/commit-message-agent-spec'
import { resolveExternalPermissionReviewerSelection } from './external-permission-reviewer-model-selection'

const LOW_HIGH_THINKING = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' }
]

describe('external permission reviewer default model selection', () => {
  it('picks the newest fast Luna model for Codex instead of the heavy flagship default', () => {
    const listing: CommitMessageModel[] = [
      {
        id: 'gpt-6.3-astro',
        label: 'GPT-6.3 Astro',
        isDefault: true,
        thinkingLevels: LOW_HIGH_THINKING,
        defaultThinkingLevel: 'high'
      },
      {
        id: 'gpt-5.6-luna',
        label: 'GPT-5.6 Luna',
        thinkingLevels: LOW_HIGH_THINKING,
        defaultThinkingLevel: 'medium'
      },
      {
        id: 'gpt-6-luna',
        label: 'GPT-6 Luna',
        thinkingLevels: LOW_HIGH_THINKING,
        defaultThinkingLevel: 'medium'
      }
    ]
    const resolved = resolveExternalPermissionReviewerSelection({
      agentId: 'codex',
      listing,
      availableModels: listing,
      fallbackDefaultModelId: 'gpt-5.6-terra'
    })
    expect(resolved.model).toBe('gpt-6-luna')
    expect(resolved.thinkingLevel).toBe('low')
  })

  it('picks fast Flash/Hydrogen/Helium for Antigravity over heavy Neon/Pro', () => {
    const listing: CommitMessageModel[] = [
      {
        id: 'gemini-neon',
        label: 'Gemini Neon',
        isDefault: true,
        thinkingLevels: LOW_HIGH_THINKING,
        defaultThinkingLevel: 'high'
      },
      {
        id: 'gemini-helium',
        label: 'Gemini Helium',
        thinkingLevels: LOW_HIGH_THINKING,
        defaultThinkingLevel: 'medium'
      },
      {
        id: 'gemini-hydrogen',
        label: 'Gemini Hydrogen',
        thinkingLevels: LOW_HIGH_THINKING,
        defaultThinkingLevel: 'medium'
      }
    ]
    const resolved = resolveExternalPermissionReviewerSelection({
      agentId: 'antigravity',
      listing,
      availableModels: listing,
      fallbackDefaultModelId: 'default'
    })
    expect(resolved.model).toBe('gemini-hydrogen')
    expect(resolved.thinkingLevel).toBe('low')
  })

  it('uses safe fast static fallbacks when no live listing exists yet', () => {
    expect(
      resolveExternalPermissionReviewerSelection({
        agentId: 'claude',
        listing: null,
        availableModels: [{ id: 'haiku', label: 'Haiku' }],
        fallbackDefaultModelId: 'sonnet'
      }).model
    ).toBe('haiku')

    const defaultCodex = resolveExternalPermissionReviewerSelection({
      agentId: 'codex',
      listing: null,
      availableModels: [],
      fallbackDefaultModelId: 'gpt-5.6-terra'
    })
    expect(defaultCodex.model).toBe('default')
    expect(defaultCodex.thinkingLevel).toBe('low')

    expect(
      resolveExternalPermissionReviewerSelection({
        agentId: 'amp',
        listing: null,
        availableModels: [
          { id: 'smart', label: 'Smart' },
          { id: 'rush', label: 'Rush' }
        ],
        fallbackDefaultModelId: 'smart'
      }).model
    ).toBe('rush')
  })

  it('always honors explicit user model and thinking overrides', () => {
    const listing: CommitMessageModel[] = [
      { id: 'gpt-6-luna', label: 'GPT-6 Luna', thinkingLevels: LOW_HIGH_THINKING },
      { id: 'gpt-6.3-astro', label: 'GPT-6.3 Astro', thinkingLevels: LOW_HIGH_THINKING }
    ]
    const resolved = resolveExternalPermissionReviewerSelection({
      agentId: 'codex',
      explicitModel: 'gpt-6.3-astro',
      explicitThinkingLevel: 'medium',
      listing,
      availableModels: listing,
      fallbackDefaultModelId: 'default'
    })
    expect(resolved.model).toBe('gpt-6.3-astro')
    expect(resolved.thinkingLevel).toBe('medium')
  })
})
