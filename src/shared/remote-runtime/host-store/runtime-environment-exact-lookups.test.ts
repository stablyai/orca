import { describe, expect, it } from 'vitest'
import { RuntimeRpcCallQueuePool } from '../rpc/runtime-rpc-call-queue'
import {
  bindExactEnvironmentLookups,
  exactEnvironmentLookups,
  withExactEnvironmentLookups
} from './runtime-environment-exact-lookups'

describe('a call queued behind another on the same server', () => {
  async function queuedBehind(firstExact: boolean, secondExact: boolean): Promise<boolean> {
    // One slot: the queue starts each waiting call from the end of the call before it.
    const pool = new RuntimeRpcCallQueuePool(1)
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const enqueue = (run: () => Promise<boolean>): Promise<boolean> =>
      pool.enqueue('server-1', 'status.get', bindExactEnvironmentLookups(run))
    const scoped = <T>(exact: boolean, work: () => Promise<T>): Promise<T> =>
      exact ? withExactEnvironmentLookups(work) : work()
    const first = scoped(firstExact, () =>
      enqueue(async () => {
        await held
        return exactEnvironmentLookups()
      })
    )
    const second = scoped(secondExact, () => enqueue(async () => exactEnvironmentLookups()))
    release()
    await first
    return second
  }

  it('resolves names for a non-relay call queued behind a relayed one', async () => {
    expect(await queuedBehind(true, false)).toBe(false)
  })

  it('resolves exact ids for a relayed call queued behind a non-relay one', async () => {
    expect(await queuedBehind(false, true)).toBe(true)
  })
})
