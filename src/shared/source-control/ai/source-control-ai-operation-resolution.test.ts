import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveSourceControlAiForOperation } from './source-control-ai-operation-resolution'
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

describe('resolveSourceControlAiForOperation fallbackAgent (#14428)', () => {
  it('uses an eligible fallbackAgent and its model when no explicit agent is configured', () => {
    const resolved = resolveSourceControlAiForOperation({
      settings: {
        defaultTuiAgent: 'claude',
        sourceControlAi: {
          ...getDefaultSourceControlAiSettings(),
          agentId: null,
          selectedModelByAgent: {
            claude: 'claude-sonnet-4-6',
            codex: 'gpt-6.1-terra'
          }
        }
      },
      operation: 'branchName',
      fallbackAgent: 'codex'
    })
    expect(resolved.ok).toBe(true)
    if (resolved.ok) {
      expect(resolved.value.params.agentId).toBe('codex')
      expect(resolved.value.params.model).toBe('gpt-6.1-terra')
    }
  })

  it('prefers explicit global, per-action, and repo overrides over fallbackAgent', () => {
    const global = resolveSourceControlAiForOperation({
      settings: {
        defaultTuiAgent: 'claude',
        sourceControlAi: { ...getDefaultSourceControlAiSettings(), agentId: 'opencode' }
      },
      operation: 'branchName',
      fallbackAgent: 'codex'
    })
    expect(global.ok && global.value.params.agentId).toBe('opencode')

    const defaults = getDefaultSourceControlAiSettings()
    const perAction = resolveSourceControlAiForOperation({
      settings: {
        defaultTuiAgent: 'claude',
        sourceControlAi: {
          ...defaults,
          agentId: null,
          actions: {
            ...defaults.actions,
            branchName: {
              ...defaults.actions?.branchName,
              agentId: 'opencode'
            }
          }
        }
      },
      operation: 'branchName',
      fallbackAgent: 'codex'
    })
    expect(perAction.ok && perAction.value.params.agentId).toBe('opencode')

    const repoOverride = resolveSourceControlAiForOperation({
      settings: {
        defaultTuiAgent: 'claude',
        sourceControlAi: { ...getDefaultSourceControlAiSettings(), agentId: null }
      },
      repo: {
        sourceControlAi: {
          actionOverrides: { branchName: { agentId: 'opencode' } }
        }
      },
      operation: 'branchName',
      fallbackAgent: 'codex'
    })
    expect(repoOverride.ok && repoOverride.value.params.agentId).toBe('opencode')
  })

  it('falls back to defaultTuiAgent when fallbackAgent is unsupported, naming-only, or disabled', () => {
    for (const [fallbackAgent, disabledTuiAgents] of [
      ['aider', []],
      ['amp', []],
      ['codex', ['codex']]
    ] as const) {
      const resolved = resolveSourceControlAiForOperation({
        settings: {
          defaultTuiAgent: 'claude',
          disabledTuiAgents: [...disabledTuiAgents],
          sourceControlAi: { ...getDefaultSourceControlAiSettings(), agentId: null }
        },
        operation: 'branchName',
        fallbackAgent
      })
      expect(resolved.ok, fallbackAgent).toBe(true)
      expect(resolved.ok ? resolved.value.params.agentId : undefined, fallbackAgent).toBe('claude')
    }
  })
})
