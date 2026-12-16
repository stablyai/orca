import { expect, it } from 'vitest'
import { applyNativeChatSessionOptionPicks } from '../../../native-chat/input/session-options/native-chat-session-option-defaults'
import { structuredAgentSessionSeedCatalog } from '../model-catalog/structured-agent-session-seed-catalog'
import { createStructuredSessionSelectionController } from '../selection/structured-agent-session-selection-operations'
import {
  applyStructuredAgentSessionOptions,
  createStructuredAgentSessionOptionState
} from '../structured-agent-session-options'
import { structuredAgentSessionOptionSnapshot } from '../view/structured-agent-session-option-snapshot'
import { createStructuredAgentSessionOptionsWriteOwner } from './structured-agent-session-options-write-owner'

it('keeps the launch default after a host corrects a session-only model before the first send', async () => {
  const view = applyStructuredAgentSessionOptions(
    createStructuredAgentSessionOptionState(),
    structuredAgentSessionSeedCatalog('codex'),
    {
      models: ['one', 'two', 'three'].map((id) => ({
        id,
        label: id,
        isDefault: id === 'one',
        efforts: ['low', 'high'].map((value) => ({ value, label: value }))
      })),
      current: { model: 'one', effort: 'low' },
      acceptsImages: true
    },
    { newLaunch: true }
  )
  let saved = 'one'
  let saves = 0
  const controller = createStructuredSessionSelectionController((picks) => {
    saves++
    saved =
      applyNativeChatSessionOptionPicks({
        agent: 'codex',
        persisted: { codex: { model: saved, valuesByModel: {} } },
        picks
      }).codex?.model ?? ''
  })
  const writer = createStructuredAgentSessionOptionsWriteOwner(() => ({
    controller,
    view,
    record: view.record,
    snapshot: structuredAgentSessionOptionSnapshot(view),
    ready: true,
    providerStarting: false,
    existingChat: false,
    isCurrentContext: () => true,
    flush: () => {
      for (const op of controller.pending()) {
        void controller.transmit(op, async () => ({
          kind: 'accepted',
          options:
            op.key === 'effort'
              ? { model: 'one', effort: 'high' }
              : { model: 'three', effort: 'high' }
        }))
      }
    },
    revalidate: () => {},
    revalidateOn: 'settled'
  }))
  expect(await writer.setOption('effort', 'high', { sessionOnly: true })).toBe(true)
  expect(controller.overlay().effort).toBe('high')
  expect(saves).toBe(0)
  expect(await writer.setOption('model', 'two', { sessionOnly: true })).toBe(true)
  expect(controller.overlay().model).toBe('three')
  expect(saved).toBe('one')
  expect(saves).toBe(0)
  expect(await writer.setOption('model', 'two')).toBe(true)
  expect(saved).toBe('three')
})
