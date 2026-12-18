import { expect, it } from 'vitest'
import { getDefaultSourceControlAiSettings } from '../../../source-control/ai/settings/source-control-ai-settings'
import {
  applyPromptRewritePatch,
  resolvePromptRewriteSourceControlAi
} from './prompt-rewrite-settings'

it('prefers the dedicated rewrite settings while keeping legacy action settings readable', () => {
  const sourceControlAi = getDefaultSourceControlAiSettings()
  sourceControlAi.actions = {
    ...sourceControlAi.actions,
    promptRewrite: {
      agentId: 'codex',
      commandInputTemplate: 'legacy {basePrompt}',
      agentArgs: '--settings old-settings.json'
    }
  }
  const resolved = resolvePromptRewriteSourceControlAi({
    sourceControlAi,
    commitMessageAi: undefined,
    nativeChatPromptRewrite: {
      agentId: 'claude',
      commandInputTemplate: 'new {basePrompt}'
    }
  })
  expect(resolved.actions?.promptRewrite).toEqual({
    agentId: 'claude',
    commandInputTemplate: 'new {basePrompt}'
  })
})

it('keeps Off and a reset model across saves even with a legacy recipe', () => {
  const sourceControlAi = getDefaultSourceControlAiSettings()
  sourceControlAi.actions = { promptRewrite: { agentId: 'claude' } }
  sourceControlAi.modelOverridesByOperation = {
    promptRewrite: { selectedModelByAgent: { claude: 'sonnet' } }
  }
  const settings = { sourceControlAi, commitMessageAi: undefined }
  const off = applyPromptRewritePatch(settings, { actions: { promptRewrite: { agentId: null } } })
  expect(off.modelChoice?.selectedModelByAgent).toEqual({ claude: 'sonnet' })
  const reset = applyPromptRewritePatch(
    { ...settings, nativeChatPromptRewrite: off },
    { modelOverridesByOperation: {} }
  )
  const restored = resolvePromptRewriteSourceControlAi({
    ...settings,
    nativeChatPromptRewrite: JSON.parse(JSON.stringify(reset))
  })
  expect(restored.actions?.promptRewrite?.agentId).toBeNull()
  expect(restored.modelOverridesByOperation?.promptRewrite).toBeUndefined()
})

it('never adopts a Git command or restores a revoked rewrite command', () => {
  const sourceControlAi = getDefaultSourceControlAiSettings()
  sourceControlAi.customAgentCommand = 'git-writer'
  const settings = { sourceControlAi, commitMessageAi: undefined }
  const selected = applyPromptRewritePatch(settings, {
    actions: { promptRewrite: { agentId: 'custom' } }
  })
  expect(selected.rewriteCommand).toBe('')
  const configured = applyPromptRewritePatch(
    { ...settings, nativeChatPromptRewrite: selected },
    { customAgentCommand: 'draft-writer' }
  )
  expect(configured.rewriteCommand).toBe('draft-writer')
  const cleared = applyPromptRewritePatch(
    { ...settings, nativeChatPromptRewrite: configured },
    { customAgentCommand: '' }
  )
  const saved = applyPromptRewritePatch(
    { ...settings, nativeChatPromptRewrite: cleared },
    { modelOverridesByOperation: { promptRewrite: { selectedThinkingByModel: { opus: 'high' } } } }
  )
  expect(saved.modelChoice).toEqual({ selectedThinkingByModel: { opus: 'high' } })
  expect(saved.rewriteCommand).toBe('')
  expect(sourceControlAi.customAgentCommand).toBe('git-writer')
})
