// Perf contracts (Item 2464 PR 4): N=10/100 leave cancellation via real frame reader (0 closes,
// 0 retries, 0 sibling errors), old-host <= 8 concurrent reads vs new-host immediate cancellation,
// O(1) retired-ID pruning (retire-entry-visits@100 <= 200), and live-connection capability cleanup.
import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { WebSocket } from 'ws'
import { WindowCallAbortRegistry } from '../../../main/ipc/runtime-environments/connectivity/runtime-environment-connectivity-handlers'
import { enqueueRuntimeCallOnPool } from '../../../main/runtime/environments/requests/runtime-environment-call-queue'
import { errorResponse } from '../../../main/runtime/rpc/responses/rpc-response'
import { WebSocketDispatchAborts } from '../../../main/runtime/rpc/server/web-socket-dispatch-aborts'
import { WebSocketRequests } from '../../../main/runtime/rpc/server/websocket-requests'
import type { AuthenticatedRuntimeChannel } from './remote-runtime-authenticated-channel'
import { RemoteRuntimeSharedControlConnection } from './remote-runtime-shared-control-connection'
import { readSharedControlChannelFrame } from './remote-runtime-shared-control-frame-dispatch'
import { closeSharedControlAfterError } from './remote-runtime-shared-control-refusal'
import { SharedControlRequests } from './remote-runtime-shared-control-requests'
import { SharedControlSocketGeneration } from './remote-runtime-shared-control-socket-generation'
import type {
  SharedControlLogicalSubscription,
  SharedControlPendingRequest
} from './remote-runtime-shared-control-types'
import type { PairedRuntimeConnection } from '../pairing/paired-runtime-connection'
import { ORCAD_RPC_CANCEL_RUNTIME_CAPABILITY } from '../protocol/orcad-runtime-capabilities'
import { SharedControlRetiredRequestIds } from '../requests/remote-runtime-shared-control-retired-request-ids'
import { RuntimeRpcCallQueuePool } from '../rpc/runtime-rpc-call-queue'

function parseFrameId(text: string): string {
  const parsed: unknown = JSON.parse(text)
  if (parsed && typeof parsed === 'object' && 'id' in parsed && typeof parsed.id === 'string') {
    return parsed.id
  }
  throw new Error('Expected frame id')
}

const isIdlePassiveCancel = (p: unknown): boolean =>
  !!p &&
  typeof p === 'object' &&
  'method' in p &&
  p.method === 'rpc.cancel' &&
  'idlePassive' in p &&
  p.idlePassive === true

const fakeConn = (key: string) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies connection fields read by SharedControlRequests/Connection.
  ({
    endpoint: `ws://127.0.0.1:4242/${key}`,
    hostPublicKeyB64: key,
    credential: { kind: 'token', deviceToken: 'tok-perf' }
  }) as PairedRuntimeConnection

function createSharedRequests(opts: {
  key: string
  capable: boolean
  onText: (text: string) => void
  sendEncrypted: (payload: unknown) => boolean
  ensureReady?: () => Promise<void>
}) {
  const pendingRequests = new Map<string, SharedControlPendingRequest<unknown>>()
  const subscriptions = new Map<string, SharedControlLogicalSubscription<unknown>>()
  const retiredRequestIds = new SharedControlRetiredRequestIds()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements channel methods used by sendSharedControlRequest.
  const channel = {
    state: () => 'open',
    sendText: (text: string) => {
      opts.onText(text)
      return true
    },
    sendBinary: () => true,
    close: () => {}
  } as AuthenticatedRuntimeChannel
  const requests = new SharedControlRequests({
    connection: () => fakeConn(opts.key),
    pendingRequests,
    subscriptions,
    retiredRequestIds,
    ensureReady: async () => void (await opts.ensureReady?.()),
    sendEncrypted: opts.sendEncrypted,
    wire: () => ({ state: 'ready', channel }),
    closeSubscription: () => {},
    captureSendGuard: () => () => {},
    binaryChannels: () => null
  })
  if (opts.capable) {
    requests.observeHostCapabilities([ORCAD_RPC_CANCEL_RUNTIME_CAPABILITY])
  }
  const feed = (
    raw: string,
    fail = (_err: Parameters<typeof closeSharedControlAfterError>[0]['refused']) => {}
  ) =>
    readSharedControlChannelFrame(raw, {
      pendingRequests,
      subscriptions,
      retiredRequestIds,
      deviceToken: 'tok-perf',
      send: () => true,
      binaryChannels: null,
      fail
    })
  const feedOk = (id: string, result: unknown, runtimeId: string) =>
    feed(JSON.stringify({ id, ok: true, result, _meta: { runtimeId } }))
  const enqueueShow = (
    pool: RuntimeRpcCallQueuePool,
    sel: string,
    item: string,
    sig?: AbortSignal
  ) =>
    enqueueRuntimeCallOnPool(
      pool,
      sel,
      'bots.items.owner.show',
      () =>
        requests.request('bots.items.owner.show', { botId: 'b1', item }, 15_000, undefined, sig),
      sig
    )
  return { requests, pendingRequests, subscriptions, retiredRequestIds, feed, feedOk, enqueueShow }
}

const flush = async () => {
  await Promise.resolve()
  await Promise.resolve()
}

describe('leave cancellation N/10N perf contracts', () => {
  it.each([10, 100])(
    'handles %i rapid switches on rpc.cancel.v1 hosts via real frame reader with 0 closes, 0 retries, 0 sibling errors, and 0 leaks',
    async (switchCount) => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const runtimeId = `rt-perf-${switchCount}`
        const pool = new RuntimeRpcCallQueuePool()
        const windowRegistry = new WindowCallAbortRegistry()
        const dispatchAborts = new WebSocketDispatchAborts()
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: EventEmitter double exposes WebSocket members read by WebSocketDispatchAborts.
        const ws = Object.assign(new EventEmitter(), { readyState: 1, OPEN: 1 }) as WebSocket &
          EventEmitter
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stubHost provides the exact host members exercised by rpc.cancel.
        const wsRequests = new WebSocketRequests({
          identity: {
            deviceRegistry: {
              validateToken: (t: string) =>
                t === 'tok-perf'
                  ? { deviceId: 'dev-1', deviceToken: t, scope: 'runtime', accountPhone: false }
                  : null,
              resolveAuthenticatedPrincipal: () => null
            }
          },
          accountPhones: { refuses: () => false },
          dispatchAborts,
          runtime: { parts: { host: { getRuntimeId: () => runtimeId } } },
          buildError: (id: string, code: string, msg: string) =>
            errorResponse(id, { runtimeId }, code, msg)
        } as unknown as ConstructorParameters<typeof WebSocketRequests>[0])
        const senderEmitter = new EventEmitter()
        const sender = {
          id: 7,
          isDestroyed: () => false,
          once: (e: 'destroyed', fn: () => void) => senderEmitter.once(e, fn),
          off: (e: 'destroyed', fn: () => void) => senderEmitter.off(e, fn)
        }

        const generation = new SharedControlSocketGeneration()
        const gen = generation.begin()
        let closes = 0
        let retries = 0
        let siblingSubErrors = 0
        let cancelFramesSent = 0
        let socketOpens = 0
        let socketReady = false
        const serverRegs = new Map<string, { signal: AbortSignal; dispose: () => void }>()
        const cancelDeliveries: Promise<void>[] = []

        const h = createSharedRequests({
          key: `host-perf-${switchCount}`,
          capable: true,
          onText: (text) => {
            const id = parseFrameId(text)
            serverRegs.set(id, dispatchAborts.register(ws, id))
          },
          ensureReady: async () => {
            if (!socketReady) {
              socketReady = true
              socketOpens += 1
            }
          },
          sendEncrypted: (payload) => {
            if (isIdlePassiveCancel(payload)) {
              cancelFramesSent += 1
              cancelDeliveries.push(
                Promise.resolve().then(() =>
                  wsRequests.handle(
                    JSON.stringify(payload),
                    feedFrame,
                    () => false,
                    undefined,
                    ws,
                    'tok-perf'
                  )
                )
              )
            }
            return true
          }
        })
        const feedFrame = (raw: string) =>
          h.feed(raw, (refused) =>
            closeSharedControlAfterError({
              refused,
              socketGeneration: gen,
              generation,
              onAuthenticationRejected: undefined,
              everReady: true,
              subscriptions: h.subscriptions,
              closeSocket: () => void (closes += 1),
              markError: () => {},
              isClosed: () => false,
              retry: () => void (retries += 1),
              publishDiagnostics: () => {}
            })
          )
        h.subscriptions.set('sub-live', {
          requestId: 'sub-live',
          method: 'runtime.clientEvents.subscribe',
          params: {},
          retainedParamsBytes: 0,
          callbacks: { onResponse: () => {}, onError: () => void (siblingSubErrors += 1) },
          sent: true,
          closed: false,
          closeAfterReady: false,
          remoteSubscriptionId: 'remote-sub-live'
        })

        const unrelatedCall = h.requests.request('git.status', {}, 15_000)
        await flush()
        const [unrelatedId] = Array.from(h.pendingRequests.keys())
        const unrelatedServerReg = serverRegs.get(unrelatedId!)!

        for (let i = 0; i < switchCount; i += 1) {
          const callId = `switch-${i}`
          const reg = windowRegistry.register(sender, callId)
          const pending = h.enqueueShow(pool, 'env-perf', `item-${i}`, reg.signal)
          await flush()
          expect(windowRegistry.cancel(sender.id, callId)).toBe(true)
          await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
          reg.dispose()
        }
        await Promise.all(cancelDeliveries)

        expect([
          cancelFramesSent,
          socketOpens,
          closes,
          retries,
          siblingSubErrors,
          warnSpy.mock.calls.length
        ]).toEqual([switchCount, 1, 0, 0, 0, 0])
        expect(unrelatedServerReg.signal.aborted).toBe(false)
        for (const [id, reg] of serverRegs) {
          if (id !== unrelatedId) {
            expect(reg.signal.aborted).toBe(true)
            reg.dispose()
          }
        }

        const finalReg = windowRegistry.register(sender, 'final-open')
        const finalCall = h.enqueueShow(pool, 'env-perf', 'item-final', finalReg.signal)
        await flush()
        const finalId = Array.from(h.pendingRequests.keys()).find((id) => id !== unrelatedId)!
        h.feedOk(finalId, { item: 'final' }, runtimeId)
        h.feedOk(unrelatedId!, { ok: true }, runtimeId)
        await expect(finalCall).resolves.toMatchObject({ ok: true, result: { item: 'final' } })
        await expect(unrelatedCall).resolves.toMatchObject({ ok: true })
        finalReg.dispose()
        serverRegs.get(finalId)!.dispose()
        unrelatedServerReg.dispose()
        expect([
          h.pendingRequests.size,
          windowRegistry.activeSenderCount,
          windowRegistry.activeCallCount,
          senderEmitter.listenerCount('destroyed'),
          ws.listenerCount('close'),
          ws.listenerCount('error')
        ]).toEqual([0, 0, 0, 0, 0, 0])
      } finally {
        warnSpy.mockRestore()
      }
    }
  )

  it.each([10, 100])(
    'caps concurrent running host reads at <= 8 across %i rapid switches on older hosts lacking rpc.cancel.v1',
    async (switchCount) => {
      const pool = new RuntimeRpcCallQueuePool()
      const dispatchedIds: string[] = []
      let maxConcurrent = 0
      let cancelFrames = 0
      const h = createSharedRequests({
        key: `host-old-${switchCount}`,
        capable: false,
        onText: (text) => {
          dispatchedIds.push(parseFrameId(text))
          maxConcurrent = Math.max(maxConcurrent, h.pendingRequests.size)
        },
        sendEncrypted: () => {
          cancelFrames += 1
          return true
        }
      })

      for (let i = 0; i < switchCount; i += 1) {
        const abort = new AbortController()
        const pending = h.enqueueShow(pool, 'env-old', `item-${i}`, abort.signal)
        await flush()
        abort.abort()
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
      }
      expect([cancelFrames, dispatchedIds.length, maxConcurrent]).toEqual([0, 8, 8])

      const liveCall = h.enqueueShow(pool, 'env-old', 'live')
      await Promise.resolve()
      expect(dispatchedIds.length).toBe(8)
      for (const id of dispatchedIds.slice()) {
        h.feedOk(id, { stale: true }, 'rt-old')
      }
      await flush()
      await Promise.resolve()
      expect(dispatchedIds.length).toBe(9)
      h.feedOk(dispatchedIds[8]!, { item: 'live' }, 'rt-old')
      await expect(liveCall).resolves.toMatchObject({ ok: true, result: { item: 'live' } })
      expect(h.pendingRequests.size).toBe(0)
    }
  )

  it('bounds retired-ID pruning to <= 200 visits across 100 cancel pairs and preserves expiry, refresh, capacity, and late-reply suppression', () => {
    let now = 1_000
    const retired = new SharedControlRetiredRequestIds({
      maxIds: 2_048,
      ttlMs: 60_000,
      now: () => now
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: inspecting private Map iterator solely to count entry visits for the O(1) pruning contract.
    const internalIds = (retired as unknown as { ids: Map<string, number> }).ids
    const origIter = internalIds[Symbol.iterator].bind(internalIds)
    let visits = 0
    internalIds[Symbol.iterator] = function* (): MapIterator<[string, number]> {
      for (const entry of origIter()) {
        visits += 1
        yield entry
      }
      return undefined
    }
    for (let i = 0; i < 100; i += 1) {
      retired.retire(`req-${i}`)
      retired.retire(`cancel-${i}`)
    }
    expect(visits).toBeLessThanOrEqual(200)
    expect(retired.size).toBe(200)

    const live = new SharedControlRetiredRequestIds({ maxIds: 2_048, ttlMs: 100, now: () => now })
    now = 1_000
    live.retire('a')
    now = 1_050
    live.retire('b')
    now = 1_080
    live.retire('a')
    now = 1_160
    expect([live.has('b'), live.has('a')]).toEqual([false, true])
    for (let i = 0; i < 2_050; i += 1) {
      live.retire(`cap-${i}`)
    }
    expect([live.size, live.has('cap-0'), live.has('cap-2049')]).toEqual([2_048, false, true])

    let failed = false
    readSharedControlChannelFrame(
      JSON.stringify({
        id: 'cap-2049',
        ok: true,
        result: { late: true },
        _meta: { runtimeId: 'rt-1' }
      }),
      {
        pendingRequests: new Map(),
        subscriptions: new Map(),
        retiredRequestIds: live,
        deviceToken: 'tok-perf',
        send: () => true,
        binaryChannels: null,
        fail: () => void (failed = true)
      }
    )
    expect(failed).toBe(false)
  })

  it.each([10, 100])(
    'cleans up rpc.cancel.v1 capability ownership on disconnect/replace across %i distinct hosts (0 retained memberships)',
    (hostCount) => {
      let retained = 0
      for (let i = 0; i < hostCount; i += 1) {
        const pair = fakeConn(`churn-host-${hostCount}-${i}`)
        const conn = new RemoteRuntimeSharedControlConnection(pair)
        conn.noteHostCapabilities([ORCAD_RPC_CANCEL_RUNTIME_CAPABILITY])
        expect(conn.supportsRpcCancel()).toBe(true)
        conn.close()
        retained += Number(conn.supportsRpcCancel())
        const replacement = new RemoteRuntimeSharedControlConnection(pair)
        retained += Number(replacement.supportsRpcCancel())
        replacement.close()
      }
      expect(retained).toBe(0)
    }
  )
})
