import { expect, it, vi } from 'vitest'
import { createStructuredAgentSessionOptionState } from '../structured-agent-session-options'
import { createStructuredSessionSelectionController } from '../selection/structured-agent-session-selection-operations'
import { createStructuredAgentSessionOptionsReadOwner } from './structured-agent-session-options-read-owner'

it('reconciles an unsettled provider inventory after the ordinary read retries are exhausted', async () => {
  vi.useFakeTimers()
  const seed = () => createStructuredAgentSessionOptionState('goose')
  const controller = createStructuredSessionSelectionController(() => {})
  const reader = createStructuredAgentSessionOptionsReadOwner(seed())
  const pick = controller.issue('modelProvider', 'google', null)
  controller.settle(pick, { kind: 'unknown' })
  let online = false
  const detach = reader.attach({
    owner: ['goose-session'],
    reset: [],
    sessionId: 'goose-session',
    fence: 1,
    seed,
    controller,
    eligible: true,
    optionCatalog: null,
    newLaunch: false,
    coherentCatalog: true,
    authority: () => 1,
    isCurrent: () => true,
    request: async () => {
      if (!online) {
        throw new Error('Host unavailable')
      }
      return { models: [], current: {} }
    }
  })
  try {
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersToNextTimerAsync()
    await vi.advanceTimersToNextTimerAsync()
    expect(controller.current('modelProvider')).toBe(pick)
    online = true
    await vi.advanceTimersToNextTimerAsync()
    expect(controller.current('modelProvider')).toBeUndefined()

    online = false
    const second = controller.issue('modelProvider', 'anthropic', null)
    controller.settle(second, { kind: 'accepted', options: { modelProvider: 'anthropic' } })
    reader.invalidate()
    await vi.runAllTimersAsync()
    expect(controller.current('modelProvider')).toBe(second)
    online = true
    reader.invalidate()
    await vi.advanceTimersByTimeAsync(0)
    expect(controller.current('modelProvider')).toBeUndefined()
  } finally {
    detach()
    vi.useRealTimers()
  }
})
