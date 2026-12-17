import { expect, it } from 'vitest'
import { monotonicNow } from '../../concurrency/deadline-settle-notifier'
import type { LibprocAddon } from './libproc-addon'
import { readFreshNativeTable, registerNativeRequest } from './libproc-native-reads'

it('never lets reads wedged in the kernel take more than half of the 4-thread libuv pool', async () => {
  let submitted = 0
  const wedged: LibprocAddon = {
    readProcessTable: () => {
      submitted += 1
      return new Promise(() => {})
    }
  }
  const results = await Promise.all(
    [1, 2, 3, 4, 5, 6].map((pid) =>
      readFreshNativeTable(
        wedged,
        { command: false, pids: [pid] },
        registerNativeRequest(),
        monotonicNow() + 20
      )
    )
  )
  const later = await readFreshNativeTable(
    wedged,
    { command: false, pids: [7] },
    registerNativeRequest(),
    monotonicNow() + 20
  )

  expect(submitted).toBe(2)
  expect(results).toContain('stalled')
  expect(later).toBe('stalled')
})
