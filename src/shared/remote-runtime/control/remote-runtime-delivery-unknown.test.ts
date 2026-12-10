import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ORCAD_IDLE_STOP_CLOSE_CODE,
  RUNTIME_IDLE_STOPPED_ERROR_CODE
} from '../orcad-lifecycle/orcad-idle-stop-signal'
import {
  RemoteRuntimeClientError,
  withRemoteRuntimeDeliveryUnknown
} from '../remote-runtime-client-error'
import { requestSharedControl } from '../requests/remote-runtime-shared-control-requests'
import { RuntimeRpcEnvelopeSchema } from '../rpc/runtime-rpc-envelope'
import {
  sendRemoteRuntimeRequestOnOneLink,
  type RemoteRuntimeOneLink
} from './remote-runtime-one-link'
import { sendSharedControlRequest } from './remote-runtime-shared-control-send'
import {
  rejectAllSharedControlPendingRequests,
  rejectSharedControlPendingRequest
} from './remote-runtime-shared-control-state'
import type { SharedControlPendingRequest } from './remote-runtime-shared-control-types'

afterEach(() => {
  vi.useRealTimers()
})

function startSharedRequest(
  pendingRequests: Map<string, SharedControlPendingRequest<unknown>>,
  options: {
    ensureReady: () => Promise<void>
    wireSend: (serialized: string) => boolean
    timeoutMs?: number
    onDispatched?: () => void
  }
) {
  return requestSharedControl({
    pendingRequests,
    deviceToken: 'device-token',
    method: 'bots.items.owner.comment',
    params: { item: 'item-1', text: 'Ship it' },
    timeoutMs: options.timeoutMs ?? 5_000,
    ensureReady: options.ensureReady,
    send: (requestId) =>
      sendSharedControlRequest({
        pendingRequests,
        requestId,
        send: options.wireSend,
        reject: (id, error) => rejectSharedControlPendingRequest(pendingRequests, id, error)
      }),
    onDispatched: options.onDispatched
  })
}

describe('remote runtime deliveryUnknown tracking', () => {
  it('marks only post-send shared-control drops as deliveryUnknown and preserves original error metadata', async () => {
    const pendingRequests = new Map<string, SharedControlPendingRequest<unknown>>()
    const neverReady = new Promise<void>(() => {})
    const unsent = startSharedRequest(pendingRequests, {
      ensureReady: () => neverReady,
      wireSend: () => true
    })
    const dispatched = Promise.withResolvers<void>()
    const sent = startSharedRequest(pendingRequests, {
      ensureReady: () => Promise.resolve(),
      wireSend: () => true,
      onDispatched: () => dispatched.resolve()
    })
    await dispatched.promise

    const closeError = new RemoteRuntimeClientError('unauthorized', 'Device revoked', {
      data: { reason: 'revoked' },
      pairingStage: 'access-grant',
      closeCode: 4401
    })
    rejectAllSharedControlPendingRequests(pendingRequests, closeError)

    const unsentError = await unsent.catch((error: unknown) => error)
    const sentError = await sent.catch((error: unknown) => error)

    expect(unsentError).toBe(closeError)
    expect(unsentError).toMatchObject({ deliveryUnknown: undefined })

    expect(sentError).toBeInstanceOf(RemoteRuntimeClientError)
    expect(sentError).not.toBe(closeError)
    expect(sentError).toMatchObject({
      code: 'unauthorized',
      message: 'Device revoked',
      data: { reason: 'revoked' },
      pairingStage: 'access-grant',
      closeCode: 4401,
      deliveryUnknown: true
    })
  })

  it('omits deliveryUnknown on an idle-stop close because close 4410 guarantees nothing unanswered ran', async () => {
    const pendingRequests = new Map<string, SharedControlPendingRequest<unknown>>()
    const dispatched = Promise.withResolvers<void>()
    const sent = startSharedRequest(pendingRequests, {
      ensureReady: () => Promise.resolve(),
      wireSend: () => true,
      onDispatched: () => dispatched.resolve()
    })
    await dispatched.promise

    const idleStop = new RemoteRuntimeClientError(RUNTIME_IDLE_STOPPED_ERROR_CODE, 'Host stopped')
    rejectAllSharedControlPendingRequests(pendingRequests, idleStop)

    const error = await sent.catch((caught: unknown) => caught)
    expect(error).toBe(idleStop)
    expect(error).toMatchObject({
      code: RUNTIME_IDLE_STOPPED_ERROR_CODE,
      deliveryUnknown: undefined
    })

    const ownSocketIdleClose = new RemoteRuntimeClientError(
      'remote_runtime_unavailable',
      'Host stopped idle',
      { closeCode: ORCAD_IDLE_STOP_CLOSE_CODE }
    )
    expect(withRemoteRuntimeDeliveryUnknown(ownSocketIdleClose)).toBe(ownSocketIdleClose)
    expect(ownSocketIdleClose.deliveryUnknown).toBeUndefined()
  })

  it('distinguishes pre-send and post-send shared-control timeouts and failed wire writes', async () => {
    vi.useFakeTimers()
    const pendingRequests = new Map<string, SharedControlPendingRequest<unknown>>()

    const unsentTimeout = startSharedRequest(pendingRequests, {
      ensureReady: () => new Promise<void>(() => {}),
      wireSend: () => true,
      timeoutMs: 1_000
    })
    const dispatched = Promise.withResolvers<void>()
    const sentTimeout = startSharedRequest(pendingRequests, {
      ensureReady: () => Promise.resolve(),
      wireSend: () => true,
      timeoutMs: 1_000,
      onDispatched: () => dispatched.resolve()
    })
    await dispatched.promise

    let dispatchedFailedWrite = false
    const failedWrite = startSharedRequest(pendingRequests, {
      ensureReady: () => Promise.resolve(),
      wireSend: () => false,
      onDispatched: () => {
        dispatchedFailedWrite = true
      }
    })
    const writeError = await failedWrite.catch((error: unknown) => error)
    expect(dispatchedFailedWrite).toBe(false)
    expect(writeError).toMatchObject({
      code: 'remote_runtime_unavailable',
      deliveryUnknown: undefined
    })

    vi.advanceTimersByTime(1_000)
    const preError = await unsentTimeout.catch((error: unknown) => error)
    const postError = await sentTimeout.catch((error: unknown) => error)
    expect(preError).toMatchObject({ code: 'runtime_timeout', deliveryUnknown: undefined })
    expect(postError).toMatchObject({ code: 'runtime_timeout', deliveryUnknown: true })
  })

  it('strips deliveryUnknown from wire failure frames in RuntimeRpcEnvelopeSchema', () => {
    const parsed = RuntimeRpcEnvelopeSchema.parse({
      id: 'req-1',
      ok: false,
      error: { code: 'remote_runtime_unavailable', message: 'Host refused' },
      deliveryUnknown: true
    })
    expect(parsed).toEqual({
      id: 'req-1',
      ok: false,
      error: { code: 'remote_runtime_unavailable', message: 'Host refused' }
    })
    expect('deliveryUnknown' in parsed).toBe(false)
  })

  it('strips deliveryUnknown when one-link status.get preflight fails before sending the caller RPC', async () => {
    const link: RemoteRuntimeOneLink = {
      socketGeneration: { peek: () => 1 },
      request: async () => {
        throw new RemoteRuntimeClientError('remote_runtime_unavailable', 'Connection dropped', {
          closeCode: 1006,
          deliveryUnknown: true
        })
      },
      subscribe: async () => {
        throw new Error('unused')
      }
    }

    const error = await sendRemoteRuntimeRequestOnOneLink(link, {
      method: 'bots.items.owner.comment',
      params: { item: 'item-1', text: 'Ship it' },
      timeoutMs: 1_000,
      validateStatus: () => {}
    }).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(RemoteRuntimeClientError)
    expect(error).toMatchObject({
      code: 'remote_runtime_unavailable',
      closeCode: 1006,
      deliveryUnknown: undefined
    })
  })
})
