import { expect, it } from 'vitest'
import { createListenerSet } from './listener-set'

it('preserves subscription identity and notification arguments across nested notifications', () => {
  const listeners = createListenerSet<[turn?: number]>()
  const calls: (number | undefined)[] = []
  const first = (turn?: number): void => {
    calls.push(turn)
    if (turn === 1) {
      listeners.notify(2)
    }
  }
  const stop = listeners.subscribe(first)
  listeners.subscribe(first)
  listeners.notify(1)
  stop()
  listeners.notify(3)
  expect(calls).toEqual([1, 2])
})
