import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WebSocket } from 'ws'
import { WindowCallAbortRegistry } from '../../../main/ipc/runtime-environments/connectivity/runtime-environment-connectivity-handlers'
import type { RpcRequest } from '../../../main/runtime/rpc/core'
import { RuntimeRpcStagedReplies } from '../../../main/runtime/rpc/server/runtime-rpc-staged-replies'
import { WebSocketDispatchAborts } from '../../../main/runtime/rpc/server/web-socket-dispatch-aborts'
import { WebSocketRequests } from '../../../main/runtime/rpc/server/websocket-requests'
import type { AuthenticatedRuntimeChannel } from './remote-runtime-authenticated-channel'
import { SharedControlRequests } from './remote-runtime-shared-control-requests'
import type { SharedControlPendingRequest } from './remote-runtime-shared-control-types'
import type { PairedRuntimeConnection } from '../pairing/paired-runtime-connection'
import { ORCAD_RPC_CANCEL_RUNTIME_CAPABILITY } from '../protocol/orcad-runtime-capabilities'
import { observeRemoteRuntimeHostStatusCapabilities } from '../remote-runtime-client-framing'
import { SharedControlRetiredRequestIds } from '../requests/remote-runtime-shared-control-retired-request-ids'
import { sendSharedControlRequestInParts } from '../requests/runtime-rpc-staged-reply-adapter'
import { RUNTIME_RPC_CALL_IN_PARTS_METHOD } from '../rpc/runtime-rpc-staged-reply'

type CapturedFrame = {
  id: string
  method: string
  params?: unknown
  idlePassive?: boolean
}

function toCapturedFrame(value: unknown): CapturedFrame {
  if (
    value !== null &&
    typeof value === 'object' &&
    'id' in value &&
    typeof value.id === 'string' &&
    'method' in value &&
    typeof value.method === 'string'
  ) {
    return {
      id: value.id,
      method: value.method,
      ...('params' in value ? { params: value.params } : {}),
      ...('idlePassive' in value && typeof value.idlePassive === 'boolean'
        ? { idlePassive: value.idlePassive }
        : {})
    }
  }
  throw new Error('Expected RPC frame with string id and method')
}

function createFakeWebSocket(
  readyState: 0 | 1 | 2 | 3 = 1
): WebSocket & EventEmitter & { readyState: 0 | 1 | 2 | 3; OPEN: 1 } {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: EventEmitter test double exposes the WebSocket members read by WebSocketDispatchAborts.
  const emitter = new EventEmitter() as WebSocket &
    EventEmitter & { readyState: 0 | 1 | 2 | 3; OPEN: 1 }
  emitter.readyState = readyState
  emitter.OPEN = 1
  return emitter
}

function createFakeConnection(hostPublicKeyB64: string): PairedRuntimeConnection {
  const conn: Pick<PairedRuntimeConnection, 'hostPublicKeyB64' | 'credential'> = {
    hostPublicKeyB64,
    credential: { kind: 'token', deviceToken: 'tok-test' }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies the connection fields read by SharedControlRequests.
  return conn as PairedRuntimeConnection
}

function createFakeChannel(onFrame: (frame: CapturedFrame) => void): AuthenticatedRuntimeChannel {
  const channel: Pick<AuthenticatedRuntimeChannel, 'state' | 'sendText' | 'sendBinary' | 'close'> =
    {
      state: () => 'open',
      sendText: (text: string) => {
        onFrame(toCapturedFrame(JSON.parse(text)))
        return true
      },
      sendBinary: () => true,
      close: () => {}
    }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements the channel methods used by sendSharedControlRequest.
  return channel as AuthenticatedRuntimeChannel
}

function createRequestsHarness(options: {
  hostPublicKeyB64: string
  sendEncrypted?: (payload: unknown) => boolean
  ensureReady?: (timeoutMs: number, signal?: AbortSignal) => Promise<void>
}) {
  const pendingRequests = new Map<string, SharedControlPendingRequest<unknown>>()
  const retiredRequestIds = new SharedControlRetiredRequestIds()
  const sentFrames: CapturedFrame[] = []
  let openCount = 0
  const sendEncrypted =
    options.sendEncrypted ??
    ((payload: unknown) => {
      sentFrames.push(toCapturedFrame(payload))
      return true
    })
  const channel = createFakeChannel((frame) => sentFrames.push(frame))
  const requests = new SharedControlRequests({
    connection: () => createFakeConnection(options.hostPublicKeyB64),
    pendingRequests,
    subscriptions: new Map(),
    retiredRequestIds,
    ensureReady: async (timeoutMs, signal) => {
      if (options.ensureReady) {
        await options.ensureReady(timeoutMs, signal)
        return
      }
      openCount += 1
    },
    sendEncrypted,
    wire: () => ({ state: 'ready', channel }),
    closeSubscription: () => {},
    captureSendGuard: () => () => {},
    binaryChannels: () => null
  })
  return { requests, pendingRequests, retiredRequestIds, sentFrames, getOpenCount: () => openCount }
}

function createServerRequestsHarness(dispatchAborts: WebSocketDispatchAborts) {
  const replies: unknown[] = []
  const stubHost = {
    identity: {
      deviceRegistry: {
        validateToken: (token: string) =>
          token === 'tok-test'
            ? {
                deviceId: 'dev-1',
                deviceToken: 'tok-test',
                scope: 'runtime',
                accountPhone: false
              }
            : null,
        resolveAuthenticatedPrincipal: () => null
      }
    },
    accountPhones: { refuses: () => false },
    stagedReplies: { admit: () => null },
    dispatchAborts,
    serverRelay: { relay: null, hostCatalog: null, runtimeClients: null },
    shareRequests: { dispatch: async () => {} },
    deviceRequests: { dispatch: async () => {} },
    pairedDeviceContexts: { contextFor: () => ({}) },
    dispatcher: { ensureMethodLoaded: async () => null },
    runtime: { bots: { list: () => [] }, getClientDefaultScopeHost: () => null },
    workspaces: { ownsRecipeWorkspaceRemoval: () => false },
    buildError: (id: string, code: string, message: string) => ({
      id,
      ok: false,
      error: { code, message }
    })
  }
  type WsHost = ConstructorParameters<typeof WebSocketRequests>[0]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stubHost provides the exact host methods exercised by rpc.cancel handling.
  const host = stubHost as unknown as WsHost
  const wsRequests = new WebSocketRequests(host)
  return {
    wsRequests,
    replies,
    handle: (raw: string, ws: WebSocket) =>
      wsRequests.handle(
        raw,
        (response) => replies.push(JSON.parse(response)),
        () => false,
        undefined,
        ws,
        'tok-test'
      )
  }
}

describe('shared-control rpc.cancel wire cancellation', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('sends idlePassive rpc.cancel on abort for capable hosts, aborts matching server signal, and leaves unrelated calls undisturbed', async () => {
    const hostKey = 'host-key-capable-1'
    observeRemoteRuntimeHostStatusCapabilities(hostKey, {
      runtimeId: 'rt-1',
      capabilities: [ORCAD_RPC_CANCEL_RUNTIME_CAPABILITY]
    })

    const harness = createRequestsHarness({ hostPublicKeyB64: hostKey })
    const abortController = new AbortController()
    const itemCall = harness.requests.request(
      'bots.items.owner.show',
      { botId: 'b1', item: 'i1' },
      15_000,
      undefined,
      abortController.signal
    )
    const unrelatedCall = harness.requests.request('git.status', {}, 15_000)
    await Promise.resolve()
    await Promise.resolve()

    const [itemFrame, unrelatedFrame] = harness.sentFrames
    expect(itemFrame?.method).toBe('bots.items.owner.show')
    expect(unrelatedFrame?.method).toBe('git.status')

    // Register both requests on the server socket and wire rpc.cancel delivery.
    const ws = createFakeWebSocket()
    const dispatchAborts = new WebSocketDispatchAborts()
    const itemReg = dispatchAborts.register(ws, itemFrame!.id)
    const unrelatedReg = dispatchAborts.register(ws, unrelatedFrame!.id)
    const server = createServerRequestsHarness(dispatchAborts)

    abortController.abort()
    await expect(itemCall).rejects.toMatchObject({ name: 'AbortError' })

    const cancelFrame = harness.sentFrames.find((frame) => frame.method === 'rpc.cancel')
    expect(cancelFrame).toBeDefined()
    expect(cancelFrame?.params).toEqual({ requestId: itemFrame!.id })
    expect(cancelFrame?.idlePassive).toBe(true)
    expect(harness.retiredRequestIds.has(cancelFrame!.id)).toBe(true)

    await server.handle(JSON.stringify(cancelFrame), ws)
    expect(server.replies).toEqual([{ id: cancelFrame!.id, ok: true, result: { cancelled: true } }])
    expect(itemReg.signal.aborted).toBe(true)
    expect(unrelatedReg.signal.aborted).toBe(false)

    // Unrelated call still settles normally.
    const unrelatedPending = harness.pendingRequests.get(unrelatedFrame!.id)
    expect(unrelatedPending).toBeDefined()
    harness.pendingRequests.delete(unrelatedFrame!.id)
    clearTimeout(unrelatedPending!.timeout)
    unrelatedPending!.resolve({
      id: unrelatedFrame!.id,
      ok: true,
      result: { clean: true },
      _meta: { runtimeId: 'rt-1' }
    })
    await expect(unrelatedCall).resolves.toMatchObject({ ok: true, result: { clean: true } })

    itemReg.dispose()
    unrelatedReg.dispose()
    expect(ws.listenerCount('close')).toBe(0)
    expect(ws.listenerCount('error')).toBe(0)
  })

  it('sends zero rpc.cancel frames to older hosts without ORCAD_RPC_CANCEL_RUNTIME_CAPABILITY', async () => {
    const hostKey = 'host-key-older-1'
    observeRemoteRuntimeHostStatusCapabilities(hostKey, {
      runtimeId: 'rt-old',
      capabilities: []
    })

    const harness = createRequestsHarness({ hostPublicKeyB64: hostKey })
    const controller = new AbortController()
    const call = harness.requests.request(
      'bots.items.owner.show',
      { botId: 'b1', item: 'i1' },
      15_000,
      undefined,
      controller.signal
    )
    await Promise.resolve()
    await Promise.resolve()

    controller.abort()
    await expect(call).rejects.toMatchObject({ name: 'AbortError' })
    const cancelFrames = harness.sentFrames.filter((frame) => frame.method === 'rpc.cancel')
    expect(cancelFrames).toHaveLength(0)
  })

  it('preserves #84560 staged replies and cancels wrapped rpc.callInParts requests cleanly', async () => {
    const hostKey = 'host-key-staged-1'
    observeRemoteRuntimeHostStatusCapabilities(hostKey, {
      runtimeId: 'rt-staged',
      capabilities: [ORCAD_RPC_CANCEL_RUNTIME_CAPABILITY]
    })

    const harness = createRequestsHarness({ hostPublicKeyB64: hostKey })
    const controller = new AbortController()
    const stagedCall = sendSharedControlRequestInParts(
      {},
      (...rawArgs) => harness.requests.request(...rawArgs),
      () => () => {},
      undefined,
      'bots.items.owner.show',
      { botId: 'b1', item: 'i-big' },
      15_000,
      undefined,
      controller.signal
    )
    await Promise.resolve()
    await Promise.resolve()

    const wrappedFrame = harness.sentFrames[0]!
    expect(wrappedFrame.method).toBe(RUNTIME_RPC_CALL_IN_PARTS_METHOD)

    // Server admits rpc.callInParts keeping the outer request.id.
    const stagedReplies = new RuntimeRpcStagedReplies(() => 'rt-staged')
    const rpcReq: RpcRequest = {
      id: wrappedFrame.id,
      authToken: 'tok-test',
      method: wrappedFrame.method,
      params: wrappedFrame.params
    }
    const admitted = stagedReplies.admit(rpcReq, JSON.stringify(wrappedFrame), 'dev-1', () => {})
    expect(admitted?.request.id).toBe(wrappedFrame.id)

    const ws = createFakeWebSocket()
    const dispatchAborts = new WebSocketDispatchAborts()
    const reg = dispatchAborts.register(ws, admitted!.request.id)
    const server = createServerRequestsHarness(dispatchAborts)

    controller.abort()
    await expect(stagedCall).rejects.toMatchObject({ name: 'AbortError' })

    const cancelFrame = harness.sentFrames.find((frame) => frame.method === 'rpc.cancel')
    expect(cancelFrame?.params).toEqual({ requestId: wrappedFrame.id })
    expect(cancelFrame?.idlePassive).toBe(true)

    await server.handle(JSON.stringify(cancelFrame), ws)
    expect(reg.signal.aborted).toBe(true)
    reg.dispose()
  })

  it('handles failure cases cleanly: cancel after completion, unknown requestId, pre-dispatch abort, disconnect, and timeout', async () => {
    const hostKey = 'host-key-failures-1'
    observeRemoteRuntimeHostStatusCapabilities(hostKey, {
      runtimeId: 'rt-fail',
      capabilities: [ORCAD_RPC_CANCEL_RUNTIME_CAPABILITY]
    })

    // 1. Cancel after completion -> zero rpc.cancel frames.
    const completedHarness = createRequestsHarness({ hostPublicKeyB64: hostKey })
    const completedController = new AbortController()
    const completedCall = completedHarness.requests.request(
      'bots.items.owner.show',
      { botId: 'b1', item: 'i1' },
      15_000,
      undefined,
      completedController.signal
    )
    await Promise.resolve()
    await Promise.resolve()
    const [completedFrame] = completedHarness.sentFrames
    const completedPending = completedHarness.pendingRequests.get(completedFrame!.id)!
    completedHarness.pendingRequests.delete(completedFrame!.id)
    clearTimeout(completedPending.timeout)
    completedPending.resolve({
      id: completedFrame!.id,
      ok: true,
      result: { ok: true },
      _meta: { runtimeId: 'rt-fail' }
    })
    await expect(completedCall).resolves.toMatchObject({ ok: true })
    completedController.abort()
    expect(completedHarness.sentFrames.filter((f) => f.method === 'rpc.cancel')).toHaveLength(0)

    // 2. Unknown requestId on server -> replies { cancelled: true } without throwing.
    const ws = createFakeWebSocket()
    const dispatchAborts = new WebSocketDispatchAborts()
    const server = createServerRequestsHarness(dispatchAborts)
    await server.handle(
      JSON.stringify({ id: 'c-unknown', method: 'rpc.cancel', params: { requestId: 'missing' } }),
      ws
    )
    expect(server.replies).toEqual([{ id: 'c-unknown', ok: true, result: { cancelled: true } }])

    // 3. Abort before dispatch (during ensureReady) -> zero rpc.cancel frames.
    const gate = Promise.withResolvers<void>()
    const preDispatchHarness = createRequestsHarness({
      hostPublicKeyB64: hostKey,
      ensureReady: () => gate.promise
    })
    const preController = new AbortController()
    const preCall = preDispatchHarness.requests.request(
      'bots.items.owner.show',
      { botId: 'b1', item: 'i1' },
      15_000,
      undefined,
      preController.signal
    )
    preController.abort()
    gate.resolve()
    await expect(preCall).rejects.toMatchObject({ name: 'AbortError' })
    expect(preDispatchHarness.sentFrames).toHaveLength(0)

    // 4. Cancel during socket disconnect (sendEncrypted returns false) -> settles cleanly.
    const disconnectedHarness = createRequestsHarness({
      hostPublicKeyB64: hostKey,
      sendEncrypted: () => false
    })
    const discController = new AbortController()
    const discCall = disconnectedHarness.requests.request(
      'bots.items.owner.show',
      { botId: 'b1', item: 'i1' },
      15_000,
      undefined,
      discController.signal
    )
    await Promise.resolve()
    await Promise.resolve()
    discController.abort()
    await expect(discCall).rejects.toMatchObject({ name: 'AbortError' })

    // 5. Timeout of already-dispatched request -> sends idlePassive rpc.cancel.
    vi.useFakeTimers()
    const timeoutHarness = createRequestsHarness({ hostPublicKeyB64: hostKey })
    const timeoutCall = timeoutHarness.requests.request(
      'bots.items.owner.show',
      { botId: 'b1', item: 'i1' },
      500
    )
    await Promise.resolve()
    await Promise.resolve()
    const [timeoutFrame] = timeoutHarness.sentFrames
    vi.advanceTimersByTime(500)
    await expect(timeoutCall).rejects.toMatchObject({ code: 'runtime_timeout' })
    expect(
      timeoutHarness.sentFrames.some(
        (frame) =>
          frame.method === 'rpc.cancel' &&
          frame.idlePassive === true &&
          frame.params !== null &&
          typeof frame.params === 'object' &&
          'requestId' in frame.params &&
          frame.params.requestId === timeoutFrame!.id
      )
    ).toBe(true)
  })

  it('returns WebSocketDispatchAborts and WindowCallAbortRegistry to size 0 with 0 listeners after 30 cycles', () => {
    const dispatchAborts = new WebSocketDispatchAborts()
    const ws = createFakeWebSocket()
    const windowRegistry = new WindowCallAbortRegistry()
    const senderEmitter = new EventEmitter()
    let destroyed = false
    const sender = {
      id: 42,
      isDestroyed: () => destroyed,
      once: (event: 'destroyed', listener: () => void) => senderEmitter.once(event, listener),
      off: (event: 'destroyed', listener: () => void) => senderEmitter.off(event, listener)
    }

    for (let i = 0; i < 30; i += 1) {
      const wsReg = dispatchAborts.register(ws, `req-${i}`)
      const ipcReg = windowRegistry.register(sender, `call-${i}`)
      if (i % 3 === 0) {
        expect(dispatchAborts.abortRequest(ws, `req-${i}`)).toBe(true)
        expect(wsReg.signal.aborted).toBe(true)
        expect(windowRegistry.cancel(sender.id, `call-${i}`)).toBe(true)
        expect(ipcReg.signal.aborted).toBe(true)
        wsReg.dispose()
        ipcReg.dispose()
      } else if (i % 3 === 1) {
        wsReg.dispose()
        ipcReg.dispose()
        expect(dispatchAborts.abortRequest(ws, `req-${i}`)).toBe(false)
        expect(windowRegistry.cancel(sender.id, `call-${i}`)).toBe(false)
      } else {
        ws.emit('close')
        senderEmitter.emit('destroyed')
        expect(wsReg.signal.aborted).toBe(true)
        expect(ipcReg.signal.aborted).toBe(true)
        wsReg.dispose()
        ipcReg.dispose()
      }
    }

    // Also verify registration against an already-destroyed sender returns aborted without retaining.
    destroyed = true
    const deadReg = windowRegistry.register(sender, 'call-dead')
    expect(deadReg.signal.aborted).toBe(true)
    deadReg.dispose()

    expect(ws.listenerCount('close')).toBe(0)
    expect(ws.listenerCount('error')).toBe(0)
    expect(senderEmitter.listenerCount('destroyed')).toBe(0)
    expect(windowRegistry.activeSenderCount).toBe(0)
    expect(windowRegistry.activeCallCount).toBe(0)
  })
})
