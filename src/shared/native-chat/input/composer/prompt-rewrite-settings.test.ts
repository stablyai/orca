import { expect, it } from 'vitest'
import { getDefaultSourceControlAiSettings } from '../../../source-control/ai/settings/source-control-ai-settings'
import {
  promptRewriteSettingsFromSourceControlAi,
  resolvePromptRewriteSourceControlAi
} from './prompt-rewrite-settings'

it('prefers the dedicated rewrite settings while keeping legacy action settings readable', () => {
  const sourceControlAi = getDefaultSourceControlAiSettings()
  sourceControlAi.actions = {
    ...sourceControlAi.actions,
    promptRewrite: { agentId: 'codex', commandInputTemplate: 'legacy {basePrompt}' }
  }
  const resolved = resolvePromptRewriteSourceControlAi({
    sourceControlAi,
    commitMessageAi: undefined,
    nativeChatPromptRewrite: {
      agentId: 'claude',
      commandInputTemplate: 'new {basePrompt}'
    }
  })
  expect(resolved.actions?.promptRewrite).toMatchObject({
    agentId: 'claude',
    commandInputTemplate: 'new {basePrompt}'
  })
  expect(promptRewriteSettingsFromSourceControlAi(resolved)).toMatchObject({
    agentId: 'claude',
    commandInputTemplate: 'new {basePrompt}'
  })
})
