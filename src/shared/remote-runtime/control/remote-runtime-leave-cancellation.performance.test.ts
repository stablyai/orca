// Perf contract (Item 2464 PR 4): rapid item switches / leave cancellations at N=10 and N=100
// release Desktop queue slots immediately, send idlePassive rpc.cancel on the existing shared
// control socket (0 extra sockets), abort server context.signal, leave unrelated calls undisturbed,
// and return all tracking maps and listeners to 0.
import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import type { WebSocket } from 'ws'
import { WindowCallAbortRegistry } from '../../../main/ipc/runtime-environments/connectivity/runtime-environment-connectivity-handlers'
import { WebSocketDispatchAborts } from '../../../main/runtime/rpc/server/web-socket-dispatch-aborts'
import type { AuthenticatedRuntimeChannel } from './remote-runtime-authenticated-channel'
import { SharedControlRequests } from './remote-runtime-shared-control-requests'
import type { SharedControlPendingRequest } from './remote-runtime-shared-control-types'
import type { PairedRuntimeConnection } from '../pairing/paired-runtime-connection'
import { ORCAD_RPC_CANCEL_RUNTIME_CAPABILITY } from '../protocol/orcad-runtime-capabilities'
import { observeRemoteRuntimeHostStatusCapabilities } from '../remote-runtime-client-framing'
import { SharedControlRetiredRequestIds } from '../requests/remote-runtime-shared-control-retired-request-ids'
import { RuntimeRpcCallQueuePool } from '../rpc/runtime-rpc-call-queue'

function createFakeWebSocket(): WebSocket & EventEmitter & { readyState: number; OPEN: number } {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: EventEmitter test double exposes the WebSocket members read by WebSocketDispatchAborts.
  const emitter = new EventEmitter() as WebSocket &
    EventEmitter & { readyState: number; OPEN: number }
  emitter.readyState = 1
  emitter.OPEN = 1
  return emitter
}

function createFakeConnection(hostPublicKeyB64: string): PairedRuntimeConnection {
  const conn: Pick<PairedRuntimeConnection, 'hostPublicKeyB64' | 'credential'> = {
    hostPublicKeyB64,
    credential: { kind: 'token', deviceToken: 'tok-perf' }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies the connection fields read by SharedControlRequests.
  return conn as PairedRuntimeConnection
}

function createFakeChannel(onText: (text: string) => void): AuthenticatedRuntimeChannel {
  const channel: Pick<AuthenticatedRuntimeChannel, 'state' | 'sendText' | 'sendBinary' | 'close'> =
    {
      state: () => 'open',
      sendText: (text: string) => {
        onText(text)
        return true
      },
      sendBinary: () => true,
      close: () => {}
    }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements the channel methods used by sendSharedControlRequest.
  return channel as AuthenticatedRuntimeChannel
}

function readCancelFrame(
  payload: unknown
): { requestId: string; idlePassive: boolean | undefined } | null {
  if (
    payload === null ||
    typeof payload !== 'object' ||
    !('method' in payload) ||
    payload.method !== 'rpc.cancel' ||
    !('params' in payload) ||
    payload.params === null ||
    typeof payload.params !== 'object' ||
    !('requestId' in payload.params) ||
    typeof payload.params.requestId !== 'string'
  ) {
    return null
  }
  const idlePassive =
    'idlePassive' in payload && typeof payload.idlePassive === 'boolean'
      ? payload.idlePassive
      : undefined
  return { requestId: payload.params.requestId, idlePassive }
}

function readFrameId(text: string): string {
  const parsed: unknown = JSON.parse(text)
  if (parsed && typeof parsed === 'object' && 'id' in parsed && typeof parsed.id === 'string') {
    return parsed.id
  }
  throw new Error('Expected serialized RPC frame with string id')
}

describe('leave cancellation N/10N perf contract', () => {
  it.each([10, 100])(
    'handles %i rapid item switches without leaking queue slots, sockets, maps, or listeners',
    async (switchCount) => {
      const hostKey = `host-key-perf-${switchCount}`
      observeRemoteRuntimeHostStatusCapabilities(hostKey, {
        runtimeId: `rt-perf-${switchCount}`,
        capabilities: [ORCAD_RPC_CANCEL_RUNTIME_CAPABILITY]
      })

      const pool = new RuntimeRpcCallQueuePool()
      const windowRegistry = new WindowCallAbortRegistry()
      const dispatchAborts = new WebSocketDispatchAborts()
      const ws = createFakeWebSocket()
      const senderEmitter = new EventEmitter()
      const sender = {
        id: 7,
        isDestroyed: () => false,
        once: (event: 'destroyed', listener: () => void) => senderEmitter.once(event, listener),
        off: (event: 'destroyed', listener: () => void) => senderEmitter.off(event, listener)
      }

      const pendingRequests = new Map<string, SharedControlPendingRequest<unknown>>()
      const retiredRequestIds = new SharedControlRetiredRequestIds()
      const serverRegistrations = new Map<string, { signal: AbortSignal; dispose: () => void }>()
      let cancelFramesSent = 0
      let socketOpens = 0
      let socketReady = false
      const channel = createFakeChannel((text) => {
        const id = readFrameId(text)
        serverRegistrations.set(id, dispatchAborts.register(ws, id))
      })

      const requests = new SharedControlRequests({
        connection: () => createFakeConnection(hostKey),
        pendingRequests,
        subscriptions: new Map(),
        retiredRequestIds,
        ensureReady: async () => {
          if (!socketReady) {
            socketReady = true
            socketOpens += 1
          }
        },
        sendEncrypted: (payload) => {
          const cancel = readCancelFrame(payload)
          if (cancel) {
            expect(cancel.idlePassive).toBe(true)
            cancelFramesSent += 1
            dispatchAborts.abortRequest(ws, cancel.requestId)
          }
          return true
        },
        wire: () => ({ state: 'ready', channel }),
        closeSubscription: () => {},
        captureSendGuard: () => () => {},
        binaryChannels: () => null
      })

      // Keep one unrelated call active on the same shared control socket throughout all switches.
      const unrelatedCall = requests.request('git.status', {}, 15_000)
      await Promise.resolve()
      await Promise.resolve()
      const [unrelatedId] = Array.from(pendingRequests.keys())
      const unrelatedServerReg = serverRegistrations.get(unrelatedId!)!

      for (let i = 0; i < switchCount; i += 1) {
        const callId = `switch-${i}`
        const reg = windowRegistry.register(sender, callId)
        const pending = pool.enqueue(
          'env-perf',
          'bots.items.owner.show',
          () =>
            requests.request(
              'bots.items.owner.show',
              { botId: 'b1', item: `item-${i}` },
              15_000,
              undefined,
              reg.signal
            ),
          0,
          reg.signal
        )
        await Promise.resolve()
        await Promise.resolve()
        expect(windowRegistry.cancel(sender.id, callId)).toBe(true)
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
        reg.dispose()
      }

      // Every switched request aborted its server signal; unrelated call stayed untouched.
      expect(cancelFramesSent).toBe(switchCount)
      expect(socketOpens).toBe(1)
      expect(unrelatedServerReg.signal.aborted).toBe(false)
      for (const [id, reg] of serverRegistrations) {
        if (id !== unrelatedId) {
          expect(reg.signal.aborted).toBe(true)
          reg.dispose()
        }
      }

      // Final active item open completes immediately on the same socket.
      const finalReg = windowRegistry.register(sender, 'final-open')
      const finalCall = pool.enqueue(
        'env-perf',
        'bots.items.owner.show',
        () =>
          requests.request(
            'bots.items.owner.show',
            { botId: 'b1', item: 'item-final' },
            15_000,
            undefined,
            finalReg.signal
          ),
        0,
        finalReg.signal
      )
      await Promise.resolve()
      await Promise.resolve()
      const finalId = Array.from(pendingRequests.keys()).find((id) => id !== unrelatedId)!
      const finalPending = pendingRequests.get(finalId)!
      pendingRequests.delete(finalId)
      clearTimeout(finalPending.timeout)
      finalPending.resolve({
        id: finalId,
        ok: true,
        result: { item: 'final' },
        _meta: { runtimeId: `rt-perf-${switchCount}` }
      })
      await expect(finalCall).resolves.toMatchObject({ ok: true, result: { item: 'final' } })
      finalReg.dispose()
      serverRegistrations.get(finalId)!.dispose()

      // Finish unrelated call and verify zero leaks across every map and listener.
      const unrelatedPending = pendingRequests.get(unrelatedId!)!
      pendingRequests.delete(unrelatedId!)
      clearTimeout(unrelatedPending.timeout)
      unrelatedPending.resolve({
        id: unrelatedId!,
        ok: true,
        result: { ok: true },
        _meta: { runtimeId: `rt-perf-${switchCount}` }
      })
      await expect(unrelatedCall).resolves.toMatchObject({ ok: true })
      unrelatedServerReg.dispose()

      expect(pendingRequests.size).toBe(0)
      expect(windowRegistry.activeSenderCount).toBe(0)
      expect(windowRegistry.activeCallCount).toBe(0)
      expect(senderEmitter.listenerCount('destroyed')).toBe(0)
      expect(ws.listenerCount('close')).toBe(0)
      expect(ws.listenerCount('error')).toBe(0)
    }
  )
})
