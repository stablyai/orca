import { expect, it, vi } from 'vitest'
import { createStructuredSessionSelectionController } from './structured-agent-session-selection-operations'

const accept = (options: Record<string, string>) => ({ kind: 'accepted', options }) as const

it('leaves the new-chat model alone for a this-chat-only model pick', () => {
  const remember = vi.fn()
  const controller = createStructuredSessionSelectionController(remember)
  const operation = controller.issue('model', 'sonnet', null, undefined, undefined, false)
  controller.settle(operation, accept({ model: 'sonnet' }))
  expect(remember).toHaveBeenCalledWith([
    { modelId: 'sonnet', optionId: 'model', value: 'sonnet', adoptModelAsLaunchDefault: false }
  ])
})

it('keeps a later effort pick from adopting a this-chat-only model', () => {
  const remember = vi.fn()
  const controller = createStructuredSessionSelectionController(remember)
  controller.settle(
    controller.issue('model', 'sonnet', null, undefined, undefined, false),
    accept({ model: 'sonnet' })
  )
  controller.settle(controller.issue('effort', 'high', 'sonnet'), accept({ effort: 'high' }))
  expect(remember).toHaveBeenLastCalledWith([
    { modelId: 'sonnet', optionId: 'effort', value: 'high', adoptModelAsLaunchDefault: false }
  ])
})

it('keeps a refused model switch from making the this-chat-only model the default', () => {
  const remember = vi.fn()
  const controller = createStructuredSessionSelectionController(remember)
  controller.settle(
    controller.issue('model', 'sonnet', null, undefined, undefined, false),
    accept({ model: 'sonnet' })
  )
  controller.settle(controller.issue('model', 'opus', null), { kind: 'refused' })
  controller.settle(controller.issue('effort', 'high', 'sonnet'), accept({ effort: 'high' }))
  expect(remember).toHaveBeenLastCalledWith([
    { modelId: 'sonnet', optionId: 'effort', value: 'high', adoptModelAsLaunchDefault: false }
  ])
})

it('makes the this-chat-only model the new-chat model when asked', () => {
  const remember = vi.fn()
  const controller = createStructuredSessionSelectionController(remember)
  controller.settle(
    controller.issue('model', 'sonnet', null, undefined, undefined, false),
    accept({ model: 'sonnet' })
  )
  controller.adoptThisChatOnlyModel('sonnet')
  expect(remember).toHaveBeenLastCalledWith([
    { modelId: 'sonnet', optionId: 'model', value: 'sonnet' }
  ])
  expect(controller.thisChatOnlyModel()).toBe(false)
  controller.settle(controller.issue('effort', 'high', 'sonnet'), accept({ effort: 'high' }))
  expect(remember).toHaveBeenLastCalledWith([
    { modelId: 'sonnet', optionId: 'effort', value: 'high' }
  ])
})

it('waits for a this-chat-only switch to land before making it the new-chat model', () => {
  const remember = vi.fn()
  const controller = createStructuredSessionSelectionController(remember)
  controller.issue('model', 'sonnet', null, undefined, undefined, false)
  expect(controller.adoptThisChatOnlyModel('sonnet')).toBe(false)
  // The caller then sends a plain pick instead, which replaces the unsent one.
  const plain = controller.issue('model', 'sonnet', null)
  controller.settle(plain, { kind: 'refused' })
  expect(remember).not.toHaveBeenCalled()
  expect(controller.thisChatOnlyModel()).toBe(false)
})

it('drops the protection when a this-chat-only switch is refused', () => {
  const remember = vi.fn()
  const controller = createStructuredSessionSelectionController(remember)
  controller.settle(controller.issue('model', 'sonnet', null, undefined, undefined, false), {
    kind: 'refused'
  })
  expect(controller.thisChatOnlyModel()).toBe(false)
  controller.settle(controller.issue('effort', 'high', 'opus'), accept({ effort: 'high' }))
  expect(remember).toHaveBeenLastCalledWith([
    { modelId: 'opus', optionId: 'effort', value: 'high' }
  ])
})

it('makes only the model the chat runs the new-chat model', () => {
  const remember = vi.fn()
  const controller = createStructuredSessionSelectionController(remember)
  controller.settle(
    controller.issue('model', 'sonnet', null, undefined, undefined, false),
    accept({ model: 'sonnet' })
  )
  controller.settle(controller.issue('model', 'opus', null), { kind: 'unknown' })
  remember.mockClear()
  expect(controller.adoptThisChatOnlyModel('opus')).toBe(false)
  expect(remember).not.toHaveBeenCalled()
})
