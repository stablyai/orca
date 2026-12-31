import { describe, expect, it } from 'vitest'
import { resolveSourceControlAiForOperation } from '../source-control/ai/source-control-ai-operation-resolution'
import { getDefaultSourceControlAiSettings } from '../source-control/ai/settings/source-control-ai-settings'
import type { SourceControlAiSettings } from '../source-control/ai/settings/source-control-ai-settings-types'
import {
  applyHostChatNamingUpdate,
  projectWslHostChatNamingPush
} from './host-chat-naming-settings'

function namingModel(sourceControlAi: SourceControlAiSettings): string | undefined {
  const resolved = resolveSourceControlAiForOperation({
    settings: { sourceControlAi, defaultTuiAgent: 'claude', disabledTuiAgents: [] },
    operation: 'conversationName'
  })
  return resolved.ok ? resolved.value.params.model : undefined
}

describe('projectWslHostChatNamingPush', () => {
  it('keeps the explicit naming model ahead of an inherited local host entry', () => {
    const defaults = getDefaultSourceControlAiSettings()
    const desktop: SourceControlAiSettings = {
      ...defaults,
      selectedModelByAgentByHost: { local: { claude: 'sonnet' } },
      actions: { ...defaults.actions, conversationName: { agentId: 'claude' } },
      modelOverridesByOperation: {
        conversationName: { selectedModelByAgent: { claude: 'opus' } }
      }
    }

    const wslHost = applyHostChatNamingUpdate(
      {},
      projectWslHostChatNamingPush({ sourceControlAi: desktop })
    )

    expect(namingModel(desktop)).toBe('opus')
    expect(namingModel(wslHost)).toBe('opus')
  })
})
