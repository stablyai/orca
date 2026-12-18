import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listCommitMessageAgentCapabilities } from './generation/commit-message-agent-spec'
import { resolveSourceControlAiForOperation } from './source-control-ai-operation-resolution'
import { getDefaultSourceControlAiSettings } from './settings/source-control-ai-settings'
import type { CommitMessageAiModelCapability } from './generation/commit-message-ai-types'
import type {
  AiTextOperation,
  SourceControlAiSettings
} from './settings/source-control-ai-settings-types'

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

  it('never runs a Codex model the signed-in account does not list', () => {
    // A saved global pick from an older build that the account cannot run.
    expect(resolveCodexModel({ selectedModelByAgent: { codex: 'gpt-5.5' } })).toBe('gpt-6-luna')
    // An unrunnable per-action pick falls through to a runnable global pick.
    expect(
      resolveCodexModel({
        selectedModelByAgent: { codex: 'gpt-6.1-terra' },
        modelOverridesByOperation: { branchName: { selectedModelByAgent: { codex: 'gpt-5.5' } } }
      })
    ).toBe('gpt-6.1-terra')
    // A listing without a default and without Orca's default runs its first model.
    expect(
      resolveCodexModel({
        discoveredModelsByAgentByHost: {
          local: { codex: ACCOUNT_LISTING.map(({ isDefault: _isDefault, ...model }) => model) }
        }
      })
    ).toBe('gpt-6.1-terra')
  })

  it('lets an old listing block nothing, so a model added since still runs', () => {
    const dayAndAMinuteAgo = NOW - 24 * 60 * 60 * 1000 - 60_000
    expect(
      resolveCodexModel({
        selectedModelByAgent: { codex: 'gpt-6.2-new' },
        discoveredAtByAgentByHost: { local: { codex: dayAndAMinuteAgo } }
      })
    ).toBe('gpt-6.2-new')
  })
})

const ALL_AI_TEXT_OPERATIONS: readonly AiTextOperation[] = [
  'commitMessage',
  'pullRequest',
  'branchName',
  'conversationName',
  'dictationCleanup'
]

describe('resolveSourceControlAiForOperation with Mistral Vibe', () => {
  it('resolves Mistral Vibe for every AI text operation when explicitly selected or set as default without Claude or Codex', () => {
    for (const operation of ALL_AI_TEXT_OPERATIONS) {
      const explicit = resolveSourceControlAiForOperation({
        settings: {
          sourceControlAi: {
            ...getDefaultSourceControlAiSettings(),
            agentId: 'mistral-vibe'
          }
        },
        operation
      })
      expect(explicit, `explicit ${operation}`).toMatchObject({
        ok: true,
        value: {
          params: {
            agentId: 'mistral-vibe',
            model: 'default'
          }
        }
      })

      const viaDefault = resolveSourceControlAiForOperation({
        settings: {
          defaultTuiAgent: 'mistral-vibe',
          disabledTuiAgents: ['claude', 'codex'],
          sourceControlAi: {
            ...getDefaultSourceControlAiSettings(),
            agentId: null
          }
        },
        operation
      })
      expect(viaDefault, `default ${operation}`).toMatchObject({
        ok: true,
        value: {
          params: {
            agentId: 'mistral-vibe',
            model: 'default'
          }
        }
      })
    }
  })

  it('lists Mistral Vibe in capabilities for every AI text operation', () => {
    for (const operation of ALL_AI_TEXT_OPERATIONS) {
      expect(listCommitMessageAgentCapabilities(operation), operation).toContainEqual({
        id: 'mistral-vibe',
        label: 'Mistral Vibe',
        modelSource: 'static',
        defaultModelId: 'default',
        models: [{ id: 'default', label: 'Config default' }]
      })
    }
  })
})
