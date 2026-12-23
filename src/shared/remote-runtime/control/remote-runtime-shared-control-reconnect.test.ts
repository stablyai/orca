import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SharedControlReconnectScheduler } from './remote-runtime-shared-control-reconnect'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function waitingToRetry() {
  const scheduler = new SharedControlReconnectScheduler()
  const opens = { count: 0 }
  const retry = (notBeforeMs = 0) =>
    scheduler.scheduleWithDefaultBackoff(false, () => void (opens.count += 1), notBeforeMs)
  return { scheduler, opens, retry }
}

it('a wait ended before its retry is set skips that wait, once, and still counts the try', () => {
  const { scheduler, opens, retry } = waitingToRetry()
  scheduler.endWait()
  retry()
  expect([opens.count, scheduler.isScheduled, scheduler.attemptCount]).toEqual([1, false, 1])
  retry()
  expect([opens.count, scheduler.isScheduled, scheduler.attemptCount]).toEqual([1, true, 2])
})

it('does not skip a wait that a full computer set, nor one after the connection opened anyway', () => {
  const full = waitingToRetry()
  full.scheduler.endWait()
  full.retry(5_000)
  expect(full.opens.count).toBe(0)

  const opened = waitingToRetry()
  opened.scheduler.endWait()
  // As every opening does.
  opened.scheduler.clear()
  opened.retry()
  expect(opened.opens.count).toBe(0)
})

it('coming back from sleep sets no such wish: a retry set later waits as ever', () => {
  const { scheduler, opens, retry } = waitingToRetry()
  expect(scheduler.retryNow()).toBe(false)
  retry()
  expect(opens.count).toBe(0)
})
