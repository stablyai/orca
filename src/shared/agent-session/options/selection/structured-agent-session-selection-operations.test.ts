import { expect, it } from 'vitest'
import type { PersistedNativeChatSessionOptions } from '../../../native-chat/input/native-chat-session-options'
import { applyNativeChatSessionOptionSettingsMutation } from '../../../native-chat/input/session-options/native-chat-session-option-defaults'
import { createStructuredSessionSelectionController } from './structured-agent-session-selection-operations'

it('keeps an explicit model choice when a later effort change is accepted first', async () => {
  let saved: PersistedNativeChatSessionOptions = { codex: { interactive: { model: 'old' } } }
  const controller = createStructuredSessionSelectionController((picks) => {
    saved =
      applyNativeChatSessionOptionSettingsMutation(saved, {
        type: 'apply-picks',
        agent: 'codex',
        picks
      }) ?? saved
  })
  const model = controller.issue('model', 'new', 'old')
  const effort = controller.issue('effort', 'high', 'new', undefined, undefined, {
    adoptsModel: false
  })
  await controller.transmit(effort, async () => ({ kind: 'accepted', options: { effort: 'high' } }))
  expect(saved.codex?.interactive?.model).toBe('old')

  await controller.transmit(model, async () => ({ kind: 'accepted', options: { model: 'new' } }))
  expect(saved.codex?.interactive).toMatchObject({
    model: 'new',
    valuesByModel: { new: { effort: 'high' } }
  })
})
