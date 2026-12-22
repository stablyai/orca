import { describe, expect, it } from 'vitest'
import { normalizeSourceControlAiSettings } from '../../source-control/ai/settings/source-control-ai-settings'
import {
  dictationCleanupTimeoutSeconds,
  dictationCleanupUsesCustomCommand,
  resolveDictationCleanupAgent
} from './dictation-cleanup'

function settingsWith(
  dictationCleanup: { agentId?: 'claude' | 'custom' | null } | undefined,
  customAgentCommand = 'ollama run llama3.1 {prompt}'
) {
  return {
    defaultTuiAgent: 'claude' as const,
    sourceControlAi: {
      ...normalizeSourceControlAiSettings(undefined),
      agentId: 'custom' as const,
      customAgentCommand,
      ...(dictationCleanup ? { actions: { dictationCleanup } } : {})
    }
  }
}

describe('dictationCleanupUsesCustomCommand', () => {
  it('follows the global Custom command when cleanup has no agent of its own', () => {
    expect(dictationCleanupUsesCustomCommand(settingsWith(undefined))).toBe(true)
    expect(resolveDictationCleanupAgent(settingsWith(undefined))).toBe('custom')
  })

  it('stays on Custom command while the command is still empty', () => {
    const settings = settingsWith({ agentId: 'custom' }, '')
    expect(dictationCleanupUsesCustomCommand(settings)).toBe(true)
    expect(resolveDictationCleanupAgent(settings)).toBeNull()
  })

  it('treats an explicit default agent as not the Custom command, like the resolver', () => {
    const settings = settingsWith({ agentId: null })
    expect(dictationCleanupUsesCustomCommand(settings)).toBe(false)
    expect(resolveDictationCleanupAgent(settings)).toBe('claude')
  })

  it('is false when cleanup picks a TUI agent', () => {
    expect(dictationCleanupUsesCustomCommand(settingsWith({ agentId: 'claude' }))).toBe(false)
  })
})

describe('dictationCleanupTimeoutSeconds', () => {
  it('keeps a saved wait and clamps one outside 1 to 60 seconds', () => {
    expect(dictationCleanupTimeoutSeconds({ aiCleanupTimeoutSeconds: 25 })).toBe(25)
    expect(dictationCleanupTimeoutSeconds({ aiCleanupTimeoutSeconds: 0 })).toBe(1)
    expect(dictationCleanupTimeoutSeconds({ aiCleanupTimeoutSeconds: 90 })).toBe(60)
  })
})
