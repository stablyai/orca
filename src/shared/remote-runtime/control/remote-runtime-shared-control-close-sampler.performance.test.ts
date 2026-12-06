// Perf contract for #58440: rotating hosts past the key cap must not refresh one host's budget.
import { afterEach, expect, it, vi } from 'vitest'
import {
  SharedControlCloseSampler,
  type SharedControlCloseSummary
} from './remote-runtime-shared-control-close-sampler'

afterEach(() => {
  vi.useRealTimers()
})

it('past the key cap, new keys are only counted and a returning key keeps its spent budget', () => {
  vi.useFakeTimers()
  const summaries: SharedControlCloseSummary[] = []
  const sampler = new SharedControlCloseSampler((summary) => summaries.push(summary))
  const reported: string[] = []
  const close = (environmentId: string): void => {
    const key = { environmentId, cause: 'socket_close', closeCode: 4001, state: 'awaiting_ready' }
    if (sampler.admit(key)) {
      reported.push(environmentId)
    }
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    close('env-a')
  }
  for (let other = 0; other < 256; other += 1) {
    close(`env-${other}`)
  }
  close('env-a')
  vi.advanceTimersByTime(300_000)

  // 256 keys fit: env-a and 255 others; the 256th other is counted in the overflow window.
  expect(reported.filter((id) => id === 'env-a')).toHaveLength(3)
  expect(reported).toHaveLength(258)
  expect(summaries).toMatchObject([
    { environmentId: 'env-a', suppressedCount: 1 },
    { environmentId: '*', suppressedCount: 1 }
  ])
  const suppressed = summaries.reduce((sum, summary) => sum + summary.suppressedCount, 0)
  expect(reported.length + suppressed).toBe(260)
})
