import { throwIfSignalAborted } from '../../concurrency/abort-signal-reason'
import type { SharedControlRawRequest } from '../control/remote-runtime-shared-control-types'
import { RemoteRuntimeClientError, stripRequestSentData } from '../remote-runtime-client-error'
import type { RuntimeRequestPreparation, RuntimeRpcResponse } from '../rpc/runtime-rpc-envelope'
import * as staged from '../rpc/runtime-rpc-staged-reply'
import { captureRpcDispatchScope } from './remote-runtime-dispatch-observation'
import { remoteRuntimeTimeoutError } from './remote-runtime-request-frames'
import { readRuntimeRpcStagedReply } from './runtime-rpc-staged-reply-read'

type StagedReplyOutcome =
  | 'ok'
  | 'expired'
  | 'malformed'
  | 'timeout'
  | 'disconnected'
  | 'aborted'
  | 'capacity'

export type StagedReplyMethodPolicy = {
  onOutcome?: (outcome: StagedReplyOutcome) => void
  /** A longer reply answers `reply_too_large` without reading its parts. */
  maxLength?: number
}

const CODE_OUTCOME: Record<string, StagedReplyOutcome> = {
  not_found: 'expired',
  runtime_timeout: 'timeout',
  invalid_runtime_response: 'malformed',
  [staged.RUNTIME_RPC_REPLY_TOO_LARGE_CODE]: 'capacity'
}

const wrapParams = (method: string, params: unknown) =>
  params === undefined ? { method } : { method, params }

function remainingBudgetMs(deadline: number): number {
  const left = deadline - performance.now()
  if (left <= 0) {
    throw remoteRuntimeTimeoutError()
  }
  return Math.ceil(left)
}

const wrapPrep = (
  method: string,
  params: unknown,
  prepare?: RuntimeRequestPreparation
): RuntimeRequestPreparation | undefined =>
  prepare &&
  (({ envelope, measure }) => {
    const s = prepare({ params, envelope, measure: (p, e) => measure(wrapParams(method, p), e) })
    return { params: wrapParams(method, s.params), envelope: s.envelope }
  })

export async function readStagedReplyWithBudget<TResult>(
  response: RuntimeRpcResponse<TResult>,
  code: string,
  deadline: number,
  signal: AbortSignal | undefined,
  readPart: (
    p: staged.RuntimeRpcReadStagedReplyParams,
    ms: number
  ) => Promise<RuntimeRpcResponse<staged.RuntimeRpcStagedReplyPart>>,
  { onOutcome, maxLength }: StagedReplyMethodPolicy = {}
): Promise<RuntimeRpcResponse<TResult>> {
  if (!response.ok && response.error.code === staged.RUNTIME_RPC_REPLY_TOO_LARGE_CODE) {
    onOutcome?.('capacity')
    return response
  }
  if (response.ok || response.error.code !== code) {
    return response
  }
  let partCode: string | null = null
  try {
    const joined = await readRuntimeRpcStagedReply<TResult>(
      response,
      async (part) => {
        throwIfSignalAborted(signal)
        const reply = await readPart(part, remainingBudgetMs(deadline))
        if (!reply.ok && partCode === null) {
          partCode = reply.error.code
        }
        // A missing part says nothing about the existence of the item.
        if (!reply.ok && reply.error.code === 'not_found') {
          return { ...reply, error: { ...reply.error, code: 'staged_reply_expired' } }
        }
        return reply
      },
      { code, maxLength }
    )
    throwIfSignalAborted(signal)
    const capacity = !joined.ok && joined.error.code === staged.RUNTIME_RPC_REPLY_TOO_LARGE_CODE
    onOutcome?.(
      partCode !== null ? (CODE_OUTCOME[partCode] ?? 'disconnected') : capacity ? 'capacity' : 'ok'
    )
    return joined
  } catch (error) {
    const aborted = signal?.aborted || (error instanceof Error && error.name === 'AbortError')
    const codeKey = error instanceof RemoteRuntimeClientError ? CODE_OUTCOME[error.code] : undefined
    onOutcome?.(aborted ? 'aborted' : (codeKey ?? 'disconnected'))
    if (!(error instanceof RemoteRuntimeClientError)) {
      throw error
    }
    // The host already answered the call; only reading a part of that answer went unsent.
    throw new RemoteRuntimeClientError(error.code, error.message, {
      pairingStage: error.pairingStage,
      closeCode: error.closeCode,
      data: stripRequestSentData(error.data)
    })
  }
}

/** Set while the socket whose computer refused the wrapper is up; an upgrade needs a new socket. */
export type StagedReplyRefusal = { assertSameSocket?: () => void }

function refusedOnThisSocket(refusal: StagedReplyRefusal): boolean {
  try {
    refusal.assertSameSocket?.()
  } catch {
    refusal.assertSameSocket = undefined
  }
  return refusal.assertSameSocket !== undefined
}

export async function sendSharedControlRequestInParts<TResult>(
  refusal: StagedReplyRefusal,
  rawRequest: SharedControlRawRequest,
  captureSocketGuard: () => () => void,
  policy: StagedReplyMethodPolicy,
  ...[method, params, timeoutMs, envelope, signal, send]: Parameters<SharedControlRawRequest>
): Promise<RuntimeRpcResponse<TResult>> {
  if (refusedOnThisSocket(refusal)) {
    return rawRequest<TResult>(method, params, timeoutMs, envelope, signal, send)
  }
  const dispatchScope = captureRpcDispatchScope()
  const deadline = performance.now() + (send?.responseTimeoutMs ?? timeoutMs)
  let fired = false
  const onDispatched = send?.onDispatched
    ? () => {
        if (!fired) {
          fired = true
          send.onDispatched?.()
        }
      }
    : undefined
  let assertSameSocket = (): void => {}
  const first = await rawRequest<TResult>(
    staged.RUNTIME_RPC_CALL_IN_PARTS_METHOD,
    wrapParams(method, params),
    timeoutMs,
    envelope,
    signal,
    {
      ...send,
      beforeSend: () => {
        send?.beforeSend?.()
        assertSameSocket = captureSocketGuard()
      },
      onDispatched,
      prepareRequest: wrapPrep(method, params, send?.prepareRequest)
    }
  )
  if (first.ok) {
    return first
  }
  const { code, message } = first.error
  const wrapper = staged.RUNTIME_RPC_CALL_IN_PARTS_METHOD
  const unsupported =
    (code === 'method_not_found' && message === `Unknown method: ${wrapper}`) ||
    (code === 'forbidden' &&
      message === `Method '${wrapper}' is not served by this computer, so it is not relayed`)
  if (unsupported) {
    refusal.assertSameSocket = assertSameSocket
    dispatchScope?.reset()
    throwIfSignalAborted(signal)
    const ms = remainingBudgetMs(deadline)
    const retry = () =>
      rawRequest<TResult>(method, params, ms, envelope, signal, {
        ...send,
        onDispatched,
        responseTimeoutMs: ms
      })
    return dispatchScope ? dispatchScope.run(retry) : retry()
  }
  const partSend = (ms: number) => ({
    beforeSend: () => {
      send?.beforeSend?.()
      assertSameSocket()
    },
    ...(send?.idlePassive ? { idlePassive: true } : {}),
    responseTimeoutMs: ms
  })
  return readStagedReplyWithBudget(
    first,
    staged.RUNTIME_RPC_REPLY_IN_PARTS_CODE,
    deadline,
    signal,
    (part, ms) =>
      rawRequest<staged.RuntimeRpcStagedReplyPart>(
        staged.RUNTIME_RPC_READ_STAGED_REPLY_METHOD,
        part,
        ms,
        undefined,
        signal,
        partSend(ms)
      ),
    policy
  )
}
