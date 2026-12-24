// Regression contract for the orca-environment-store 17,227 sends / 22m storm:
// every successful remote RPC response calls markEnvironmentUsedFromResponse -> markEnvironmentUsed.
// Previously, the 60s LAST_USED_PERSIST_INTERVAL_MS throttle only ran inside the worker thread while
// the main-thread client cleared all read caches and posted a worker IPC message on every call.
import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTempDirs } from '../../testing/remove-temp-dirs.test-support'
import { encodePairingOffer } from '../pairing/pairing'
import { runEnvironmentStoreBatch } from './runtime-environment-store-batch'
import {
  addEnvironmentFromPairingCode,
  listEnvironments,
  markEnvironmentUsed,
  removeEnvironment
} from './runtime-environment-store'
import { clearEnvironmentListCache } from './runtime-environment-store-list-cache'
import { environmentStoreWriteCount } from './runtime-environment-store-write-generation'
import { closeEnvironmentStore } from './runtime-environment-store-worker-client'
import type { EnvironmentStoreRequest } from './runtime-environment-store-worker-protocol'
import {
  clearMarkEnvironmentUsedThrottle,
  LAST_USED_PERSIST_INTERVAL_MS
} from './runtime-environment-used-throttle'

const dispatchedRequests: EnvironmentStoreRequest[] = []
let failNextMarkUsed = false

class FakeEnvironmentStoreWorker extends EventEmitter {
  private readonly baseWrites = environmentStoreWriteCount()
  private lastWrites = 0

  postMessage(request: EnvironmentStoreRequest): void {
    dispatchedRequests.push(request)
    queueMicrotask(() => {
      if (
        failNextMarkUsed &&
        request.commands.some((command) => command.operation === 'markEnvironmentUsed')
      ) {
        failNextMarkUsed = false
        this.emit('message', {
          id: request.id,
          writes: this.lastWrites,
          results: request.commands.map(() => ({
            ok: false,
            error: { code: 'runtime_error', message: 'Simulated markEnvironmentUsed failure' }
          }))
        })
        return
      }
      const response = structuredClone(runEnvironmentStoreBatch(request))
      response.writes -= this.baseWrites
      this.lastWrites = response.writes
      this.emit('message', response)
    })
  }
  ref(): void {}
  unref(): void {}
  terminate(): Promise<number> {
    return Promise.resolve(0)
  }
}

vi.mock('../../../main/worker-threads/worker-thread-spawn', () => ({
  spawnWorkerThread: () => new FakeEnvironmentStoreWorker()
}))

const PAIRING_DEVICE_TOKEN = 'private-device-token'

function countDispatchedCommands(operation?: string): number {
  let count = 0
  for (const request of dispatchedRequests) {
    for (const command of request.commands) {
      if (operation === undefined || command.operation === operation) {
        count += 1
      }
    }
  }
  return count
}

function createPairingCode(seed: string): string {
  return encodePairingOffer({
    v: 2,
    endpoint: 'wss://server.example/runtime',
    publicKeyB64: Buffer.alloc(32, seed).toString('base64'),
    deviceToken: PAIRING_DEVICE_TOKEN
  })
}

describe('markEnvironmentUsed main-thread throttle performance contract', () => {
  const tempDirs: string[] = []
  let userDataPath: string

  beforeEach(() => {
    dispatchedRequests.length = 0
    failNextMarkUsed = false
    clearEnvironmentListCache()
    clearMarkEnvironmentUsedThrottle()
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-env-used-throttle-'))
    tempDirs.push(userDataPath)
    // Start fake clock ahead of real OS file mtimes so list-cache stamp settlement (>3s) is deterministic.
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(Date.now() + 100_000)
  })

  afterEach(async () => {
    vi.useRealTimers()
    clearEnvironmentListCache()
    clearMarkEnvironmentUsedThrottle()
    await removeTempDirs(tempDirs.splice(0))
  })

  afterAll(async () => {
    await closeEnvironmentStore()
  })

  it('throttles 100 rapid markEnvironmentUsed calls within 60s to 1 worker dispatch with 0 listEnvironments cache invalidations, then dispatches again after 60_001ms', async () => {
    const env = await addEnvironmentFromPairingCode(userDataPath, {
      name: 'Alpha',
      pairingCode: createPairingCode('alpha')
    })
    // Seed a fresh on-disk lastUsedAt, then reset only the main-thread throttle map to simulate a cold client.
    await markEnvironmentUsed(userDataPath, env.id, { now: Date.now() - 5_000 })
    clearMarkEnvironmentUsedThrottle()
    // Warm the main-thread listEnvironments cache.
    const initialList = await listEnvironments(userDataPath)
    expect(initialList).toHaveLength(1)
    dispatchedRequests.length = 0

    // Verify listEnvironments is served from cache before the burst.
    await listEnvironments(userDataPath)
    expect(countDispatchedCommands('listEnvironments')).toBe(0)

    // 100 rapid calls (synchronous burst + spaced ticks inside the 60s window).
    await Promise.all(
      Array.from({ length: 50 }, () =>
        markEnvironmentUsed(userDataPath, env.id, { runtimeId: 'rt-1' })
      )
    )
    for (let i = 0; i < 50; i += 1) {
      vi.advanceTimersByTime(1_000)
      await markEnvironmentUsed(userDataPath, env.id, { runtimeId: 'rt-1' })
    }
    expect(countDispatchedCommands('markEnvironmentUsed')).toBe(1)

    // Even after the 1 dispatched markEnvironmentUsed + 99 throttled calls, listEnvironments stays warm
    // once the first call persists or skips writing without clearing read caches.
    const postBurstList = await listEnvironments(userDataPath)
    expect(postBurstList[0]?.id).toBe(env.id)
    // Only the first call persisted runtimeId='rt-1' (updating environments.json on disk); warm again and
    // verify a second 100-call burst with no identity change causes 0 worker sends and 0 cache invalidations.
    dispatchedRequests.length = 0
    await listEnvironments(userDataPath)
    expect(countDispatchedCommands('listEnvironments')).toBe(0)

    await Promise.all(
      Array.from({ length: 100 }, () =>
        markEnvironmentUsed(userDataPath, env.id, { runtimeId: 'rt-1' })
      )
    )
    expect(countDispatchedCommands('markEnvironmentUsed')).toBe(0)
    await listEnvironments(userDataPath)
    expect(countDispatchedCommands('listEnvironments')).toBe(0)

    // Advance past the 60s throttle window by 60_001ms: the next call must dispatch again.
    vi.advanceTimersByTime(LAST_USED_PERSIST_INTERVAL_MS + 1)
    const expectedTimestamp = Date.now()
    await markEnvironmentUsed(userDataPath, env.id, { runtimeId: 'rt-1' })
    expect(countDispatchedCommands('markEnvironmentUsed')).toBe(1)
    const refreshed = await listEnvironments(userDataPath)
    expect(refreshed[0]?.lastUsedAt).toBe(expectedTimestamp)
  })

  it('preserves listEnvironments cache when markEnvironmentUsed dispatches without writing to disk', async () => {
    const env = await addEnvironmentFromPairingCode(userDataPath, {
      name: 'Fresh',
      pairingCode: createPairingCode('fresh')
    })
    await markEnvironmentUsed(userDataPath, env.id, { now: Date.now() - 1_000 })
    clearMarkEnvironmentUsedThrottle()
    await listEnvironments(userDataPath)
    dispatchedRequests.length = 0

    // 100 rapid calls with no identity change: 1st dispatches to worker (which sees fresh lastUsedAt
    // and skips disk write), remaining 99 are throttled on main thread, and 0 listEnvironments invalidations occur.
    await Promise.all(Array.from({ length: 100 }, () => markEnvironmentUsed(userDataPath, env.id)))
    expect(countDispatchedCommands('markEnvironmentUsed')).toBe(1)

    const listed = await listEnvironments(userDataPath)
    expect(listed).toHaveLength(1)
    expect(countDispatchedCommands('listEnvironments')).toBe(0)
  })

  it('respects explicit now timestamps including backward clock resets', async () => {
    const env = await addEnvironmentFromPairingCode(userDataPath, {
      name: 'Clock',
      pairingCode: createPairingCode('clock')
    })
    dispatchedRequests.length = 0

    await markEnvironmentUsed(userDataPath, env.id, { now: 1_000_000 })
    await markEnvironmentUsed(userDataPath, env.id, { now: 1_059_999 })
    expect(countDispatchedCommands('markEnvironmentUsed')).toBe(1)

    // Exact 60_000ms boundary dispatches again.
    await markEnvironmentUsed(userDataPath, env.id, { now: 1_060_000 })
    expect(countDispatchedCommands('markEnvironmentUsed')).toBe(2)

    // Explicit earlier timestamp (or fake clock reset backwards) dispatches instead of staying throttled.
    await markEnvironmentUsed(userDataPath, env.id, { now: 500_000 })
    expect(countDispatchedCommands('markEnvironmentUsed')).toBe(3)
  })

  it('persists a newly reported platform during the throttle window and coalesces repeats', async () => {
    const env = await addEnvironmentFromPairingCode(userDataPath, {
      name: 'Desktop',
      pairingCode: createPairingCode('desktop')
    })
    const usage = { runtimeId: 'rt-1', pairingDeviceToken: PAIRING_DEVICE_TOKEN }
    await markEnvironmentUsed(userDataPath, env.id, usage)
    dispatchedRequests.length = 0

    for (let i = 0; i < 3; i++) {
      await markEnvironmentUsed(userDataPath, env.id, { ...usage, hostPlatform: 'win32' })
    }
    expect(countDispatchedCommands('markEnvironmentUsed')).toBe(1)
    expect((await listEnvironments(userDataPath))[0]?.hostPlatform).toBe('win32')
  })

  it('bypasses throttle when runtimeId or pairedDeviceId changes, then throttles identical follow-ups', async () => {
    const env = await addEnvironmentFromPairingCode(userDataPath, {
      name: 'Identity',
      pairingCode: createPairingCode('identity')
    })
    dispatchedRequests.length = 0

    await markEnvironmentUsed(userDataPath, env.id, { runtimeId: 'rt-1' })
    await markEnvironmentUsed(userDataPath, env.id, { runtimeId: 'rt-1' })
    expect(countDispatchedCommands('markEnvironmentUsed')).toBe(1)

    // New runtimeId within 60s must dispatch immediately.
    await markEnvironmentUsed(userDataPath, env.id, { runtimeId: 'rt-2' })
    expect(countDispatchedCommands('markEnvironmentUsed')).toBe(2)

    // Status probe providing pairedDeviceId + installationId + pairingDeviceToken within 60s must dispatch immediately.
    await markEnvironmentUsed(userDataPath, env.id, {
      runtimeId: 'rt-2',
      pairedDeviceId: 'device-1',
      installationId: 'inst-1',
      pairingDeviceToken: PAIRING_DEVICE_TOKEN
    })
    expect(countDispatchedCommands('markEnvironmentUsed')).toBe(3)

    // Repeated calls with same runtimeId or same pairedDeviceId/installationId+token stay throttled.
    await markEnvironmentUsed(userDataPath, env.id, { runtimeId: 'rt-2' })
    await markEnvironmentUsed(userDataPath, env.id, {
      runtimeId: 'rt-2',
      pairedDeviceId: 'device-1',
      installationId: 'inst-1',
      pairingDeviceToken: PAIRING_DEVICE_TOKEN
    })
    expect(countDispatchedCommands('markEnvironmentUsed')).toBe(3)

    // A new installationId with the saved token dispatches immediately, then throttles.
    const nextInstall = {
      runtimeId: 'rt-2',
      pairedDeviceId: 'device-1',
      installationId: 'inst-2',
      pairingDeviceToken: PAIRING_DEVICE_TOKEN
    }
    await markEnvironmentUsed(userDataPath, env.id, nextInstall)
    await markEnvironmentUsed(userDataPath, env.id, nextInstall)
    expect(countDispatchedCommands('markEnvironmentUsed')).toBe(4)

    const [stored] = await listEnvironments(userDataPath)
    expect(stored?.runtimeId).toBe('rt-2')
    expect(stored?.pairedDeviceId).toBe('device-1')
    expect(stored?.installationId).toBe('inst-2')

    // Clearing installationId on revocation (null + saved token) bypasses throttle without extending lastUsedAt freshness.
    await markEnvironmentUsed(userDataPath, env.id, {
      installationId: null,
      pairingDeviceToken: PAIRING_DEVICE_TOKEN,
      now: Date.now() + 55_000
    })
    expect(countDispatchedCommands('markEnvironmentUsed')).toBe(5)
    expect((await listEnvironments(userDataPath))[0]?.installationId).toBeUndefined()
    await markEnvironmentUsed(userDataPath, env.id, { now: Date.now() + 65_000 })
    expect(countDispatchedCommands('markEnvironmentUsed')).toBe(6)
  })

  it('releases throttle on failure, clears on delete/re-create, and isolates multiple store paths', async () => {
    // Failure clears the reservation so a retry dispatches cleanly.
    await expect(markEnvironmentUsed(userDataPath, 'missing-env')).rejects.toThrow(
      'Unknown environment'
    )
    await expect(markEnvironmentUsed(userDataPath, 'missing-env')).rejects.toThrow(
      'Unknown environment'
    )
    expect(countDispatchedCommands('markEnvironmentUsed')).toBe(2)

    const secondStorePath = mkdtempSync(join(tmpdir(), 'orca-env-used-throttle-second-'))
    tempDirs.push(secondStorePath)
    const envA = await addEnvironmentFromPairingCode(userDataPath, {
      name: 'Shared',
      pairingCode: createPairingCode('store-a')
    })
    const envB = await addEnvironmentFromPairingCode(secondStorePath, {
      name: 'Shared',
      pairingCode: createPairingCode('store-b')
    })
    // Warm store B's list cache; writing lastUsedAt to store A must not invalidate store B.
    await listEnvironments(secondStorePath)
    dispatchedRequests.length = 0

    await markEnvironmentUsed(userDataPath, envA.name)
    await markEnvironmentUsed(userDataPath, envA.name)
    expect(countDispatchedCommands('markEnvironmentUsed')).toBe(1)

    await listEnvironments(secondStorePath)
    expect(countDispatchedCommands('listEnvironments')).toBe(0)

    // Store B throttles independently even with the same selector name.
    await markEnvironmentUsed(secondStorePath, envB.name)
    expect(countDispatchedCommands('markEnvironmentUsed')).toBe(2)

    // Delete + re-create invalidates throttle so markEnvironmentUsed dispatches again immediately.
    await removeEnvironment(userDataPath, envA.id)
    const recreated = await addEnvironmentFromPairingCode(userDataPath, {
      name: 'Shared',
      pairingCode: createPairingCode('store-a')
    })
    dispatchedRequests.length = 0
    await markEnvironmentUsed(userDataPath, recreated.name)
    expect(countDispatchedCommands('markEnvironmentUsed')).toBe(1)
  })

  it('invalidates conflicting runtimeId coverage between untokenized and tokenized updates', async () => {
    const env = await addEnvironmentFromPairingCode(userDataPath, {
      name: 'RuntimeSwap',
      pairingCode: createPairingCode('runtime-swap')
    })
    dispatchedRequests.length = 0

    // Untokenized A -> tokenized B -> untokenized A -> tokenized B must never drop an update.
    await markEnvironmentUsed(userDataPath, env.id, { runtimeId: 'rt-A' })
    await markEnvironmentUsed(userDataPath, env.id, {
      runtimeId: 'rt-B',
      pairingDeviceToken: PAIRING_DEVICE_TOKEN
    })
    expect((await listEnvironments(userDataPath))[0]?.runtimeId).toBe('rt-B')

    await markEnvironmentUsed(userDataPath, env.id, { runtimeId: 'rt-A' })
    expect((await listEnvironments(userDataPath))[0]?.runtimeId).toBe('rt-A')

    await markEnvironmentUsed(userDataPath, env.id, {
      runtimeId: 'rt-B',
      pairingDeviceToken: PAIRING_DEVICE_TOKEN
    })
    expect((await listEnvironments(userDataPath))[0]?.runtimeId).toBe('rt-B')
    expect(countDispatchedCommands('markEnvironmentUsed')).toBe(4)
  })

  it('never leaks unconfirmed pair coverage from a failed command onto an overlapping plain mark', async () => {
    const env = await addEnvironmentFromPairingCode(userDataPath, {
      name: 'PairRetry',
      pairingCode: createPairingCode('pair-retry')
    })
    dispatchedRequests.length = 0

    // 1. Tokenized status command A with pairedDeviceId fails in flight.
    // 2. Overlapping plain RPC command B with a different runtimeId succeeds.
    failNextMarkUsed = true
    const failedPair = markEnvironmentUsed(userDataPath, env.id, {
      runtimeId: 'rt-X',
      pairedDeviceId: 'device-retry',
      pairingDeviceToken: PAIRING_DEVICE_TOKEN
    })
    const plainRpc = markEnvironmentUsed(userDataPath, env.id, { runtimeId: 'rt-Y' })
    await expect(failedPair).rejects.toThrow('Simulated markEnvironmentUsed failure')
    await plainRpc

    expect((await listEnvironments(userDataPath))[0]?.pairedDeviceId).toBeUndefined()

    // 3. Retry of A (or with rt-Y) must still dispatch and persist pairedDeviceId.
    await markEnvironmentUsed(userDataPath, env.id, {
      runtimeId: 'rt-Y',
      pairedDeviceId: 'device-retry',
      pairingDeviceToken: PAIRING_DEVICE_TOKEN
    })
    const [stored] = await listEnvironments(userDataPath)
    expect(stored?.pairedDeviceId).toBe('device-retry')
    expect(countDispatchedCommands('markEnvironmentUsed')).toBe(3)
  })
})
