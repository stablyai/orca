import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CLAUDE_WINDOW_SUFFIX_LISTINGS,
  claudeModelListing
} from '../../agent-session/options/model-catalog/claude-model-list.test-fixture'
import { parseClaudeModels } from './generation/commit-message-model-parsers'
import { saveSourceControlAiActionModelChoice } from './settings/source-control-ai-action-model-choice'
import { withDiscoveredModels } from './settings/source-control-ai-model-selection'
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

it('runs a saved Claude pick and its effort on the labelled row that replaced its id', () => {
  const saved = 'custom-provider/claude-opus-5-6'
  const listing = CLAUDE_WINDOW_SUFFIX_LISTINGS.find(({ rows }) => rows[0][0] === `${saved}[1m]`)!
  const discovered = parseClaudeModels(
    claudeModelListing(
      listing.models.map((model) => ({
        ...Object(model),
        supportsEffort: true,
        supportedEffortLevels: ['low', 'high']
      }))
    )
  )
  const defaults = getDefaultSourceControlAiSettings()
  const sourceControlAi: SourceControlAiSettings = {
    ...defaults,
    ...withDiscoveredModels(defaults, 'claude', discovered, 'local', NOW),
    agentId: 'claude',
    selectedModelByAgent: { claude: saved },
    modelOverridesByOperation: { branchName: { selectedThinkingByModel: { [saved]: 'high' } } }
  }
  const run = (source: SourceControlAiSettings) => {
    const resolved = resolveSourceControlAiForOperation({
      settings: { sourceControlAi: source },
      operation: 'branchName'
    })
    return resolved.ok ? resolved.value.params : undefined
  }
  expect(run(sourceControlAi)).toMatchObject({ model: `${saved}[1m]`, thinkingLevel: 'high' })
  expect(run(sourceControlAi)?.usesOrcaDefaultModel).toBeUndefined()

  // Resetting the shown effort also clears the one saved under the old id.
  const reset = saveSourceControlAiActionModelChoice({
    target: { type: 'global' },
    settings: { sourceControlAi, commitMessageAi: undefined },
    actionId: 'branchName',
    agentId: 'claude',
    change: { field: 'effort', modelId: `${saved}[1m]`, value: undefined }
  })
  expect('sourceControlAi' in reset && run(reset.sourceControlAi)?.thinkingLevel).toBe('low')

  // A listing that still names both windows keeps each one's own effort.
  const bothListed = {
    ...sourceControlAi,
    ...withDiscoveredModels(
      defaults,
      'claude',
      [...discovered, { ...discovered[0], id: saved }],
      'local',
      NOW
    )
  }
  expect(run(bothListed)).toMatchObject({ model: saved, thinkingLevel: 'high' })
  expect(
    run({ ...bothListed, selectedModelByAgent: { claude: `${saved}[1m]` } })?.thinkingLevel
  ).toBe('low')
})
