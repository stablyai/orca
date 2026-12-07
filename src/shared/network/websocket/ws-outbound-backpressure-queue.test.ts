import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWsOutboundBackpressureQueue } from './ws-outbound-backpressure-queue'

describe('createWsOutboundBackpressureQueue priority lanes', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('drains high-priority frames ahead of parked normal frames while keeping FIFO order within each lane', () => {
    const sent: string[] = []
    let bufferedAmount = 1024
    const onOverflow = vi.fn()
    const queue = createWsOutboundBackpressureQueue<string>({
      send: (frame) => sent.push(frame),
      byteLengthOf: (frame) => frame.length,
      getBufferedAmount: () => bufferedAmount,
      isWritable: () => true,
      softCapBytes: 512,
      onOverflow
    })

    expect(queue.enqueue('bulk-1')).toBe(true)
    expect(queue.enqueue('bulk-2')).toBe(true)
    expect(queue.enqueue('probe-1', { priority: 'high' })).toBe(true)
    expect(queue.enqueue('bulk-3')).toBe(true)
    expect(queue.enqueue('send-2', { priority: 'high' })).toBe(true)
    expect(sent).toEqual([])
    expect(queue.evidence().queuedFrames).toBe(5)

    bufferedAmount = 0
    vi.runOnlyPendingTimers()

    expect(sent).toEqual(['probe-1', 'send-2', 'bulk-1', 'bulk-2', 'bulk-3'])
    expect(queue.queuedBytes()).toBe(0)
    expect(queue.evidence()).toEqual({ queuedBytes: 0, queuedFrames: 0, storageSlots: 0 })
    expect(onOverflow).not.toHaveBeenCalled()
  })

  it('sends a high-priority frame immediately when the wire has room even if normal frames are parked', () => {
    const sent: string[] = []
    let bufferedAmount = 1024
    const queue = createWsOutboundBackpressureQueue<string>({
      send: (frame) => sent.push(frame),
      byteLengthOf: (frame) => frame.length,
      getBufferedAmount: () => bufferedAmount,
      isWritable: () => true,
      softCapBytes: 512,
      onOverflow: vi.fn()
    })

    expect(queue.enqueue('bulk-1')).toBe(true)
    expect(sent).toEqual([])

    // Wire cleared before the 25ms drain poll fired; an incoming high-priority frame sends right away.
    bufferedAmount = 0
    expect(queue.enqueue('probe-now', { priority: 'high' })).toBe(true)
    expect(sent).toEqual(['probe-now'])

    vi.runOnlyPendingTimers()
    expect(sent).toEqual(['probe-now', 'bulk-1'])
  })

  it('supports canceling parked entries independently in both priority lanes', () => {
    const sent: string[] = []
    let bufferedAmount = 1024
    const queue = createWsOutboundBackpressureQueue<string>({
      send: (frame) => sent.push(frame),
      byteLengthOf: (frame) => frame.length,
      getBufferedAmount: () => bufferedAmount,
      isWritable: () => true,
      softCapBytes: 512,
      onOverflow: vi.fn()
    })

    const bulk = queue.enqueueCancelable('bulk-1')
    const probe1 = queue.enqueueCancelable('probe-1', { priority: 'high' })
    const probe2 = queue.enqueueCancelable('probe-2', { priority: 'high' })

    expect(probe1.cancel()).toBe(true)
    expect(probe1.cancel()).toBe(false)
    expect(bulk.cancel()).toBe(true)
    expect(queue.evidence().queuedFrames).toBe(1)

    bufferedAmount = 0
    vi.runOnlyPendingTimers()
    expect(sent).toEqual(['probe-2'])
    expect(probe2.cancel()).toBe(false)
  })
})
