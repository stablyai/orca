import type { PairedRuntimeConnection } from '../pairing/paired-runtime-connection'
// Share envelopes across CLI/desktop/non-Electron clients without client-to-client imports.
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { OrchestrationCompatibilityEvidence } from '../../orchestration/orchestration-compatibility-evidence'
import type { RemoteOwnedPeerRun } from '../../orchestration/remote-owned-wire'

// Independently updated peers may add envelope fields; strip unknown fields while validating known ones.
const MetaSuccess = lazyZodSchema(() =>
  z
    .object({
      runtimeId: z.string()
    })
    .strip()
)

const MetaFailure = lazyZodSchema(() =>
  z
    .object({
      runtimeId: z.union([z.string(), z.null()])
    })
    .strip()
    .optional()
)

const Success = lazyZodSchema(() =>
  z
    .object({
      id: z.string(),
      ok: z.literal(true),
      result: z.unknown(),
      _meta: MetaSuccess
    })
    .strip()
)

const Failure = lazyZodSchema(() =>
  z
    .object({
      id: z.string(),
      ok: z.literal(false),
      error: z
        .object({
          code: z.string(),
          message: z.string(),
          data: z.unknown().optional()
        })
        .strip(),
      _meta: MetaFailure
    })
    .strip()
)

const Keepalive = lazyZodSchema(() =>
  z
    .object({
      _keepalive: z.literal(true)
    })
    .strip()
)

export const RuntimeRpcEnvelopeSchema = lazyZodSchema(() => z.union([Success, Failure, Keepalive]))

export type RuntimeRpcSuccess<TResult> = {
  id: string
  ok: true
  result: TResult
  _meta: {
    runtimeId: string
  }
}

export type RuntimeRpcFailure = {
  id: string
  ok: false
  error: {
    code: string
    message: string
    data?: unknown
  }
  _meta?: {
    runtimeId: string | null
  }
}

export type RuntimeRpcResponse<TResult> = RuntimeRpcSuccess<TResult> | RuntimeRpcFailure

export type RuntimeOrchestrationEnvelope = {
  orchestrationCapability?: string
  orchestrationContractVersion?: number
  orchestrationRequestId?: string
  /** A paired Orca acting as the coordinator of one of its Runs on this server. */
  orchestrationPeerRun?: RemoteOwnedPeerRun
  compatibilityInvocationId?: string
  orchestrationCompatibilityEvidence?: OrchestrationCompatibilityEvidence
  /** A paired machine's own host this call is relayed to (runtime.client-relay.v1); absent runs it there. */
  executionHost?: `runtime:${string}`
  /** Nobody asked for it (a probe): the host relayed to neither wakes for it nor counts it as use. */
  idlePassive?: true
  /** A person asked for it: the paired machine may reconnect its running host for it. */
  personAsked?: true
}

/** Which runtime a request is meant for; a host that is not that runtime refuses it before any handler. */
export const ExpectedRuntimeSourceSchema = lazyZodSchema(() =>
  z.object({
    sourceId: z.string().min(1).max(4_096),
    runtimeId: z.string().min(1).max(4_096)
  })
)

export type ExpectedRuntimeSource = {
  /** The launching profile's installation id. */
  sourceId: string
  /** The runtime the client verified for this send. */
  runtimeId: string
}

export type RuntimeRpcKeepaliveFrame = z.infer<typeof Keepalive>

export function isKeepaliveFrame(frame: unknown): frame is RuntimeRpcKeepaliveFrame {
  return (
    typeof frame === 'object' &&
    frame !== null &&
    '_keepalive' in frame &&
    (frame as { _keepalive: unknown })._keepalive === true
  )
}

/** Same-machine IPC observation only; remote hosts own their own monotonic operation budget. */
export type RuntimeRpcDispatchObservation = {
  expiresAt: number
  responseTimeoutMs: number
  responseExpiresAt?: number
}

/** Select request params from the status of the socket that will send them. */
export type RuntimeRequestSelection = {
  paramsForStatus: (status: unknown) => unknown
  onDispatch?: () => void
  /** Set when an older replacement host would misread the request: a route that reads status on
   *  another socket refuses it with this text, unsent. */
  separateSocketRefusal?: string
}

/** Internal guard; false retries preparation when its inputs changed before the owned effect. */
export type RuntimeRequestGuard = (
  connection: PairedRuntimeConnection
) => Promise<() => boolean | void>

export type RuntimeRequestPreparation = (request: {
  params: unknown
  envelope: RuntimeOrchestrationEnvelope | undefined
  measure: (params: unknown, envelope: RuntimeOrchestrationEnvelope | undefined) => number
}) => { params: unknown; envelope: RuntimeOrchestrationEnvelope | undefined }
