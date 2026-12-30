import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WebSocket } from 'ws'
import { WindowCallAbortRegistry } from '../../../main/ipc/runtime-environments/connectivity/runtime-environment-connectivity-handlers'
import type { RpcRequest } from '../../../main/runtime/rpc/core'
import { errorResponse } from '../../../main/runtime/rpc/responses/rpc-response'
import { RuntimeRpcStagedReplies } from '../../../main/runtime/rpc/server/runtime-rpc-staged-replies'
import { WebSocketDispatchAborts } from '../../../main/runtime/rpc/server/web-socket-dispatch-aborts'
import { WebSocketRequests } from '../../../main/runtime/rpc/server/websocket-requests'
import type { AuthenticatedRuntimeChannel } from './remote-runtime-authenticated-channel'
import { SharedControlRequests } from './remote-runtime-shared-control-requests'
import type { SharedControlPendingRequest } from './remote-runtime-shared-control-types'
import type { PairedRuntimeConnection } from '../pairing/paired-runtime-connection'
import { ORCAD_RPC_CANCEL_RUNTIME_CAPABILITY } from '../protocol/orcad-runtime-capabilities'
import { SharedControlRetiredRequestIds } from '../requests/remote-runtime-shared-control-retired-request-ids'
import { sendSharedControlRequestInParts } from '../requests/runtime-rpc-staged-reply-adapter'
import { RUNTIME_RPC_CALL_IN_PARTS_METHOD } from '../rpc/runtime-rpc-staged-reply'

type Frame = { id: string; method: string; params?: unknown; idlePassive?: boolean }

function toFrame(v: unknown): Frame {
  if (
    !v ||
    typeof v !== 'object' ||
    !('id' in v) ||
    !('method' in v) ||
    typeof v.id !== 'string' ||
    typeof v.method !== 'string'
  ) {
    throw new Error('Expected RPC frame')
  }
  return {
    id: v.id,
    method: v.method,
    params: 'params' in v ? v.params : undefined,
    idlePassive:
      'idlePassive' in v && typeof v.idlePassive === 'boolean' ? v.idlePassive : undefined
  }
}

function createHarness(
  opts: { sendEncrypted?: (p: unknown) => boolean; ensureReady?: () => Promise<void> } = {}
) {
  const pendingRequests = new Map<string, SharedControlPendingRequest<unknown>>()
  const retiredRequestIds = new SharedControlRetiredRequestIds()
  const sentFrames: Frame[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test doubles supply only the members read by SharedControlRequests.
  const conn = {
    hostPublicKeyB64: 'host-key-test',
    credential: { kind: 'token', deviceToken: 'tok-test' }
  } as PairedRuntimeConnection
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements channel methods used by sendSharedControlRequest.
  const channel = {
    state: () => 'open',
    sendText: (text: string) => (sentFrames.push(toFrame(JSON.parse(text))), true),
    sendBinary: () => true,
    close: () => {}
  } as AuthenticatedRuntimeChannel
  const requests = new SharedControlRequests({
    connection: () => conn,
    pendingRequests,
    subscriptions: new Map(),
    retiredRequestIds,
    ensureReady: async () => void (await opts.ensureReady?.()),
    sendEncrypted: opts.sendEncrypted ?? ((p) => (sentFrames.push(toFrame(p)), true)),
    wire: () => ({ state: 'ready', channel }),
    closeSubscription: () => {},
    captureSendGuard: () => () => {},
    binaryChannels: () => null
  })
  requests.observeHostCapabilities([ORCAD_RPC_CANCEL_RUNTIME_CAPABILITY])
  return { requests, sentFrames }
}

describe('shared-control rpc.cancel wire cancellation', () => {
  afterEach(() => vi.useRealTimers())

  it('never cancels timed-out writes (skills.installBundle) or non-allowlisted staged reads, while cancelling timed-out item reads', async () => {
    vi.useFakeTimers()
    const h = createHarness()
    const writeCall = h.requests.request('skills.installBundle', { bundleId: 'b-1' }, 500)
    const chatTreeCall = sendSharedControlRequestInParts(
      {},
      (...a) => h.requests.request(...a),
      () => () => {},
      {},
      'bots.chatTree',
      {},
      500
    )
    const showCall = h.requests.request('bots.items.owner.show', { botId: 'b1', item: 'i1' }, 500)
    await Promise.resolve()
    await Promise.resolve()
    const showFrame = h.sentFrames.find((f) => f.method === 'bots.items.owner.show')!
    vi.advanceTimersByTime(500)
    await expect(writeCall).rejects.toMatchObject({ code: 'runtime_timeout' })
    await expect(chatTreeCall).rejects.toMatchObject({ code: 'runtime_timeout' })
    await expect(showCall).rejects.toMatchObject({ code: 'runtime_timeout' })
    expect(h.sentFrames.filter((f) => f.method === 'rpc.cancel')).toEqual([
      expect.objectContaining({ params: { requestId: showFrame.id }, idlePassive: true })
    ])
  })

  it('preserves #84560 staged replies and handles unknown id, pre-dispatch abort, disconnect, and destroyed sender cleanly', async () => {
    const h = createHarness()
    const abort = new AbortController()
    const stagedCall = sendSharedControlRequestInParts(
      {},
      (...a) => h.requests.request(...a),
      () => () => {},
      {},
      'bots.items.owner.show',
      { botId: 'b1', item: 'i-big' },
      15_000,
      undefined,
      abort.signal
    )
    await Promise.resolve()
    await Promise.resolve()
    const wrapped = h.sentFrames[0]!
    expect(wrapped.method).toBe(RUNTIME_RPC_CALL_IN_PARTS_METHOD)
    const stagedReplies = new RuntimeRpcStagedReplies(() => 'rt-staged')
    const admitted = stagedReplies.admit(
      {
        id: wrapped.id,
        authToken: 'tok-test',
        method: wrapped.method,
        params: wrapped.params
      } satisfies RpcRequest,
      JSON.stringify(wrapped),
      'dev-1',
      () => {}
    )
    expect(admitted?.request.id).toBe(wrapped.id)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: EventEmitter double supplies WebSocket members read by WebSocketDispatchAborts.
    const ws = Object.assign(new EventEmitter(), { readyState: 1, OPEN: 1 }) as WebSocket &
      EventEmitter
    const dispatchAborts = new WebSocketDispatchAborts()
    const reg = dispatchAborts.register(ws, admitted!.request.id)
    const rawReplies: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stubHost provides the exact host members exercised by rpc.cancel.
    const wsRequests = new WebSocketRequests({
      identity: {
        deviceRegistry: {
          validateToken: (t: string) =>
            t === 'tok-test'
              ? { deviceId: 'dev-1', deviceToken: t, scope: 'runtime', accountPhone: false }
              : null,
          resolveAuthenticatedPrincipal: () => null
        }
      },
      accountPhones: { refuses: () => false },
      dispatchAborts,
      runtime: { parts: { host: { getRuntimeId: () => 'rt-staged' } } },
      buildError: (id: string, code: string, msg: string) =>
        errorResponse(id, { runtimeId: 'rt-staged' }, code, msg)
    } as unknown as ConstructorParameters<typeof WebSocketRequests>[0])
    const handleWs = (payload: unknown) =>
      wsRequests.handle(
        JSON.stringify(payload),
        (r) => rawReplies.push(r),
        () => false,
        undefined,
        ws,
        'tok-test'
      )

    abort.abort()
    await expect(stagedCall).rejects.toMatchObject({ name: 'AbortError' })
    await handleWs(h.sentFrames.find((f) => f.method === 'rpc.cancel')!)
    expect(reg.signal.aborted).toBe(true)
    reg.dispose()

    await handleWs({ id: 'c-missing', method: 'rpc.cancel', params: { requestId: 'missing' } })
    expect(JSON.parse(rawReplies.at(-1)!)).toEqual({
      id: 'c-missing',
      ok: true,
      result: { cancelled: true },
      _meta: { runtimeId: 'rt-staged' }
    })

    const gate = Promise.withResolvers<void>()
    const preH = createHarness({ ensureReady: () => gate.promise })
    const preAbort = new AbortController()
    const preCall = preH.requests.request(
      'bots.items.owner.show',
      {},
      15_000,
      undefined,
      preAbort.signal
    )
    preAbort.abort()
    gate.resolve()
    await expect(preCall).rejects.toMatchObject({ name: 'AbortError' })
    expect(preH.sentFrames).toHaveLength(0)

    const discH = createHarness({ sendEncrypted: () => false })
    const discAbort = new AbortController()
    const discCall = discH.requests.request(
      'bots.items.owner.show',
      {},
      15_000,
      undefined,
      discAbort.signal
    )
    await Promise.resolve()
    await Promise.resolve()
    discAbort.abort()
    await expect(discCall).rejects.toMatchObject({ name: 'AbortError' })

    const winReg = new WindowCallAbortRegistry()
    const emitter = new EventEmitter()
    let destroyed = false
    const sender = {
      id: 42,
      isDestroyed: () => destroyed,
      once: (e: 'destroyed', fn: () => void) => emitter.once(e, fn),
      off: (e: 'destroyed', fn: () => void) => emitter.off(e, fn)
    }
    const live = winReg.register(sender, 'c1')
    emitter.emit('destroyed')
    destroyed = true
    const dead = winReg.register(sender, 'c2')
    live.dispose()
    dead.dispose()
    expect([
      live.signal.aborted,
      dead.signal.aborted,
      ws.listenerCount('close'),
      ws.listenerCount('error'),
      emitter.listenerCount('destroyed'),
      winReg.activeSenderCount,
      winReg.activeCallCount
    ]).toEqual([true, true, 0, 0, 0, 0, 0])
  })
})
