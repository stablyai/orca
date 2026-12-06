import { expect, it } from 'vitest'
import { createWsOutboundBackpressureQueue } from './ws-outbound-backpressure-queue'

it('checks the encoded cap and older queued frames before advancing the sealer', () => {
  let buffered = 0
  let sealed = 0
  let sends = 0
  const queue = createWsOutboundBackpressureQueue<string>({
    send: () => {
      sends++
    },
    getBufferedAmount: () => buffered,
    isWritable: () => true,
    byteLengthOf: (str) => str.length,
    maxFrameBytes: 8,
    softCapBytes: 1,
    onOverflow: () => {
      throw new Error('A refusal must not end the link')
    }
  })
  const seal = () => {
    sealed++
    return 'abcdefgh'
  }
  try {
    expect(queue.sendImmediately(12, seal)).toBe('refused')
    buffered = 2
    expect(queue.enqueue('prior')).toBe(true)
    buffered = 0
    expect(queue.sendImmediately(8, seal)).toBe('refused')
    expect({ sealed, sends }).toEqual({ sealed: 0, sends: 0 })
  } finally {
    queue.dispose()
  }
})
