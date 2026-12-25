import { expect, it } from 'vitest'
import { resolveSourceControlAiForOperation } from './source-control-ai-operation-resolution'
import { getDefaultSourceControlAiSettings } from './settings/source-control-ai-settings'

it('rejects a saved Codex rewrite without changing the dictation agent', () => {
  const sourceControlAi = getDefaultSourceControlAiSettings()
  sourceControlAi.actions = {
    ...sourceControlAi.actions,
    promptRewrite: { agentId: 'codex' },
    dictationCleanup: { agentId: 'codex' }
  }
  const settings = { sourceControlAi }
  expect(
    resolveSourceControlAiForOperation({ settings, operation: 'promptRewrite' })
  ).toMatchObject({
    ok: false,
    errorCode: 'promptRewriteSetup'
  })
  expect(
    resolveSourceControlAiForOperation({ settings, operation: 'dictationCleanup' })
  ).toMatchObject({
    ok: true,
    value: { params: { agentId: 'codex' } }
  })
})
