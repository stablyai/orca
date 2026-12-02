import { expect, it, vi } from 'vitest'
import { pollWorkerAutoClose, type WorkerAutoCloseState } from './worker-auto-close'

it('discovers a follow-up in a retained chat at the idle polling interval', async () => {
  vi.useFakeTimers()
  const stopped: WorkerAutoCloseState = { kept: false, closesAt: null, stopped: true }
  const followUp: WorkerAutoCloseState = { kept: false, closesAt: null }
  const read = vi
    .fn<() => Promise<WorkerAutoCloseState | null>>()
    .mockResolvedValueOnce(stopped)
    .mockResolvedValueOnce(followUp)
  const observed: (WorkerAutoCloseState | null)[] = []
  const stop = pollWorkerAutoClose(read, (state) => observed.push(state), { pollStoppedChat: true })
  try {
    await vi.advanceTimersByTimeAsync(59_999)
    expect(observed).toEqual([stopped])
    await vi.advanceTimersByTimeAsync(1)
    expect(observed).toEqual([stopped, followUp])
  } finally {
    stop()
    vi.useRealTimers()
  }
})
