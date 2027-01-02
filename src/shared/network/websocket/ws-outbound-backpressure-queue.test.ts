import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWsOutboundBackpressureQueue } from './ws-outbound-backpressure-queue'

it('distinguishes an uncertain write from a refusal after the queue closes', () => {
  const queue = createWsOutboundBackpressureQueue<string>({
    send: () => {
      throw new Error('Socket closed during write')
    },
    byteLengthOf: (frame) => frame.length,
    isWritable: () => true,
    getBufferedAmount: () => 0,
    onOverflow: () => {}
  })

  const uncertain = queue.enqueueCancelable('first')
  const refused = queue.enqueueCancelable('second')
  expect(uncertain.accepted).toBe(false)
  expect(uncertain.attempted).toBe(true)
  expect(refused.accepted).toBe(false)
  expect(refused.attempted).toBeFalsy()
})

describe('createWsOutboundBackpressureQueue priority lanes', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('sends high-priority directly only when the high lane is empty, never overtaking parked high frames', () => {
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
    bufferedAmount = 0
    expect(queue.enqueue('probe-now', { priority: 'high' })).toBe(true)
    expect(sent).toEqual(['probe-now'])

    // Park a high-priority frame, then clear bufferedAmount: a second high-priority frame must preserve high-lane FIFO.
    bufferedAmount = 1024
    expect(queue.enqueue('high-1', { priority: 'high' })).toBe(true)
    bufferedAmount = 0
    expect(queue.enqueue('high-2', { priority: 'high' })).toBe(true)
    expect(sent).toEqual(['probe-now'])

    vi.runOnlyPendingTimers()
    expect(sent).toEqual(['probe-now', 'high-1', 'high-2', 'bulk-1'])
  })

  it('shares the wire between senders by bytes, each in its own order, and is FIFO for one', () => {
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
    const [busy, quiet] = [{}, {}]
    ;['own-1', 'own-2', 'own-3'].forEach((frame) => queue.enqueue(frame))
    ;['big-1', 'big-2', 'big-3'].forEach((frame) => queue.enqueue(frame, { sender: busy }))
    ;['tiny1', 'tiny2'].forEach((frame) => queue.enqueue(frame, { sender: quiet }))
    bufferedAmount = 0
    vi.runOnlyPendingTimers()
    expect(sent).toEqual(['own-1', 'big-1', 'tiny1', 'own-2', 'big-2', 'tiny2', 'own-3', 'big-3'])
  })

  it('supports canceling parked entries independently and releases all claimed bytes on shared overflow', () => {
    const sent: string[] = []
    let bufferedAmount = 1024
    let claimed = 0
    const onOverflow = vi.fn()
    const queue = createWsOutboundBackpressureQueue<string>({
      send: (frame) => sent.push(frame),
      byteLengthOf: (frame) => frame.length,
      getBufferedAmount: () => bufferedAmount,
      isWritable: () => true,
      softCapBytes: 512,
      maxQueuedBytes: 20,
      claimQueuedBytes: (bytes) => {
        claimed += bytes
        let released = false
        return () => {
          if (!released) {
            released = true
            claimed -= bytes
          }
        }
      },
      onOverflow
    })

    const bulk = queue.enqueueCancelable('bulk-1')
    const probe1 = queue.enqueueCancelable('probe-1', { priority: 'high' })
    const probe2 = queue.enqueueCancelable('probe-2', { priority: 'high' })

    expect(probe1.cancel()).toBe(true)
    expect(probe1.cancel()).toBe(false)
    expect(bulk.cancel()).toBe(true)
    expect(queue.evidence().queuedFrames).toBe(1)
    expect(claimed).toBe('probe-2'.length)

    // Overflow across lanes must release every retained lease and clear both lanes.
    expect(queue.enqueue('012345678901234')).toBe(false)
    expect(onOverflow).toHaveBeenCalledWith(expect.objectContaining({ cap: 'maxQueuedBytes' }))
    expect(claimed).toBe(0)
    expect(queue.evidence()).toEqual({ queuedBytes: 0, queuedFrames: 0, storageSlots: 0 })
    expect(probe2.cancel()).toBe(false)
  })

  it('gives a waiting bulk frame a share while normal frames keep coming', () => {
    const sent: string[] = []
    const queue = createWsOutboundBackpressureQueue<string>({
      send: (frame) => sent.push(frame),
      byteLengthOf: (frame) => frame.length,
      getBufferedAmount: () => (sent.length < 12 ? 0 : 1024),
      isWritable: () => true,
      softCapBytes: 512,
      pacing: () => ({
        opensInMs: () => (sent.length === 0 ? Math.max(0, 1_000 - Date.now()) : 0),
        partBytes: () => 2,
        takePart: (frame) => ({ part: frame.slice(0, 2), rest: frame.slice(2) || null })
      }),
      onOverflow: vi.fn()
    })
    vi.setSystemTime(0)
    queue.enqueue('b1b2b3b4', { priority: 'bulk' })
    queue.enqueue('n'.repeat(40))

    // No receipt came, so only the pacing's own wait can let these out.
    vi.advanceTimersByTime(999)
    expect(sent).toEqual([])
    vi.advanceTimersByTime(1)
    expect(sent.join(' ')).toBe('nn nn nn b1 nn nn nn b2 nn nn nn b3')
  })
})
