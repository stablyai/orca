import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  EnvironmentStoreCommand,
  EnvironmentStoreSuccess
} from './runtime-environment-store-worker-protocol'
import {
  clearMarkEnvironmentUsedThrottle,
  submitEnvironmentStoreMutation
} from './runtime-environment-used-throttle'

type MarkUsedArgs = Extract<
  EnvironmentStoreCommand,
  { operation: 'markEnvironmentUsed' }
>['args'][2]

type DeferredEnqueue = {
  args: MarkUsedArgs
  resolve: () => void
  reject: (error: Error) => void
}

const TOKEN_A = 'token-a'
const TOKEN_B = 'token-b'
const USER_DATA_PATH = '/tmp/orca-throttle-unit-test'
const SELECTOR = 'env-1'
const SUCCESS: EnvironmentStoreSuccess = { operation: 'markEnvironmentUsed', value: undefined }

function markCommand(args: MarkUsedArgs = {}): EnvironmentStoreCommand {
  return { operation: 'markEnvironmentUsed', args: [USER_DATA_PATH, SELECTOR, args] }
}

function createHarness() {
  const clearReadCaches = vi.fn()
  const dispatches: DeferredEnqueue[] = []

  const submit = (args: MarkUsedArgs = {}): Promise<EnvironmentStoreSuccess> =>
    submitEnvironmentStoreMutation(
      markCommand(args),
      clearReadCaches,
      () =>
        new Promise<EnvironmentStoreSuccess>((resolve, reject) => {
          dispatches.push({
            args,
            resolve: () => resolve(SUCCESS),
            reject
          })
        })
    )

  const submitImmediate = async (args: MarkUsedArgs = {}): Promise<void> => {
    const promise = submit(args)
    dispatches.at(-1)?.resolve()
    await promise
  }

  return { clearReadCaches, dispatches, submit, submitImmediate }
}

describe('runtime-environment-used-throttle edge cases', () => {
  beforeEach(() => {
    clearMarkEnvironmentUsedThrottle()
  })

  afterEach(() => {
    clearMarkEnvironmentUsedThrottle()
  })

  it('never leaks unconfirmed pair coverage from a failed reservation onto an overlapping plain mark', async () => {
    const { dispatches, submit, submitImmediate } = createHarness()
    const now = 2_000_000

    const failedPair = submit({
      now,
      runtimeId: 'rt-X',
      pairedDeviceId: 'device-retry',
      pairingDeviceToken: TOKEN_A
    })
    const overlappingPlain = submit({ now: now + 10, runtimeId: 'rt-Y' })
    expect(dispatches).toHaveLength(2)

    dispatches[0]!.reject(new Error('Simulated markEnvironmentUsed failure'))
    dispatches[1]!.resolve()

    await expect(failedPair).rejects.toThrow('Simulated markEnvironmentUsed failure')
    await overlappingPlain

    // Retrying the pair update within 60s must dispatch because device-retry was never confirmed.
    await submitImmediate({
      now: now + 20,
      runtimeId: 'rt-Y',
      pairedDeviceId: 'device-retry',
      pairingDeviceToken: TOKEN_A
    })
    expect(dispatches).toHaveLength(3)
  })

  it('does not resolve from confirmed state or coalesce with stale confirmed fields across mutating pending dispatches', async () => {
    const { dispatches, submit, submitImmediate } = createHarness()
    const now = 4_000_000

    await submitImmediate({
      now,
      runtimeId: 'rt-A',
      pairedDeviceId: 'device-1',
      pairingDeviceToken: TOKEN_A
    })
    dispatches.length = 0

    // P0 changes runtimeId to rt-B (succeeds), P1 tries to restore rt-A (fails);
    // concurrent rt-A must await P1 instead of resolving early from confirmed state.
    const switchToB = submit({ now: now + 10, runtimeId: 'rt-B' })
    const restoreA = submit({ now: now + 20, runtimeId: 'rt-A' })
    const coalescedA = submit({ now: now + 30, runtimeId: 'rt-A' })
    expect(dispatches).toHaveLength(2)

    dispatches[0]!.resolve()
    dispatches[1]!.reject(new Error('Restore failed'))
    await switchToB
    await expect(restoreA).rejects.toThrow('Restore failed')
    await expect(coalescedA).rejects.toThrow('Restore failed')

    // P0 updates pairedDeviceId from device-1 -> device-2 before plain P1 (rt-C);
    // P2 requesting (rt-C, device-1) must dispatch instead of coalescing onto P1 using stale confirmed device-1.
    dispatches.length = 0
    const changeDevice = submit({
      now: now + 40,
      runtimeId: 'rt-B',
      pairedDeviceId: 'device-2',
      pairingDeviceToken: TOKEN_A
    })
    const plainC = submit({ now: now + 50, runtimeId: 'rt-C' })
    const restoreDevice1 = submit({
      now: now + 60,
      runtimeId: 'rt-C',
      pairedDeviceId: 'device-1',
      pairingDeviceToken: TOKEN_A
    })
    expect(dispatches).toHaveLength(3)

    for (const d of dispatches) {
      d.resolve()
    }
    await Promise.all([changeDevice, plainC, restoreDevice1])

    // Token rotation on an unconfirmed/different token also dispatches without being blocked by TOKEN_A.
    dispatches.length = 0
    await submitImmediate({
      now: now + 70,
      runtimeId: 'rt-C',
      pairedDeviceId: 'device-1',
      pairingDeviceToken: TOKEN_B
    })
    expect(dispatches).toHaveLength(1)
  })
})
