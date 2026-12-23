import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWsOutboundBackpressureQueue } from './ws-outbound-backpressure-queue'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('sleeps until pacing opens instead of polling while only pacing holds a frame', () => {
  const opensAt = Date.now() + 5_000
  let checks = 0
  const sent: string[] = []
  const queue = createWsOutboundBackpressureQueue<string>({
    send: (frame) => sent.push(frame),
    byteLengthOf: (frame) => frame.length,
    getBufferedAmount: () => 0,
    isWritable: () => true,
    softCapBytes: 512,
    pacing: () => ({
      opensInMs: () => {
        checks += 1
        return Math.max(0, opensAt - Date.now())
      },
      partBytes: () => 512,
      takePart: (part) => ({ part, rest: null })
    }),
    onOverflow: vi.fn()
  })
  queue.enqueue('held')
  vi.advanceTimersByTime(5_000)
  expect(sent).toEqual(['held'])
  expect(checks).toBeLessThan(5)
})
