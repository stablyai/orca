import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveSourceControlAiForOperation } from './source-control-ai-operation-resolution'
import { getCommitMessageAgentSpec } from './generation/commit-message-agent-spec'
import { getTextGenerationModels } from './settings/source-control-ai-model-selection'
import { getDefaultSourceControlAiSettings } from './settings/source-control-ai-settings'
import type { CommitMessageAiModelCapability } from './generation/commit-message-ai-types'
import type { SourceControlAiSettings } from './settings/source-control-ai-settings-types'

// A ChatGPT-account Codex listing: no gpt-5.5 or gpt-5.4-mini, which the built-in rows still carry.
const ACCOUNT_LISTING: CommitMessageAiModelCapability[] = [
  { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' },
  { id: 'gpt-6-luna', label: 'GPT-6 Luna', isDefault: true }
]

// The 24h listing window reads the clock, so tests pin it.
const NOW = Date.UTC(2026, 10, 25, 12)

function resolveCodexModel(settings: Partial<SourceControlAiSettings>): string | undefined {
  const resolved = resolveSourceControlAiForOperation({
    settings: {
      sourceControlAi: {
        ...getDefaultSourceControlAiSettings(),
        agentId: 'codex',
        discoveredModelsByAgentByHost: { local: { codex: ACCOUNT_LISTING } },
        discoveredAtByAgentByHost: { local: { codex: NOW } },
        ...settings
      }
    },
    operation: 'branchName'
  })
  return resolved.ok ? resolved.value.params.model : undefined
}

describe('resolveSourceControlAiForOperation with an account model listing', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps Codex Config default selectable alongside a fresh account listing', () => {
    expect(resolveCodexModel({ selectedModelByAgent: { codex: 'default' } })).toBe('default')

    const spec = getCommitMessageAgentSpec('codex')!
    const pickerModels = getTextGenerationModels(
      spec.models,
      {
        ...getDefaultSourceControlAiSettings(),
        agentId: 'codex',
        discoveredModelsByAgentByHost: { local: { codex: ACCOUNT_LISTING } },
        discoveredAtByAgentByHost: { local: { codex: NOW } }
      },
      undefined,
      'local',
      'codex'
    )
    expect(pickerModels.map((model) => model.id)).toEqual([
      'default',
      'gpt-6.1-terra',
      'gpt-6-luna'
    ])
  })
})
