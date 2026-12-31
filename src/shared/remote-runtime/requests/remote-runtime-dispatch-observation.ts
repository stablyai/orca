import { AsyncLocalStorage } from 'node:async_hooks'
import { RUNTIME_RPC_CALL_IN_PARTS_METHOD } from '../rpc/runtime-rpc-staged-reply'

export type RpcDispatchObservation = {
  readonly method: string
  settled: boolean
  queuedAt?: number
  dequeuedAt?: number
  sentAt?: number
  requestId?: string
}
const observations = new AsyncLocalStorage<RpcDispatchObservation>()

/** Captures the active observer at call entry; never look it up inside a shared socket callback. */
export function captureRpcDispatchObserver() {
  const obs = observations.getStore()
  return (
    obs &&
    ((method: string, requestId: string) => {
      if (!obs.settled && (method === obs.method || method === RUNTIME_RPC_CALL_IN_PARTS_METHOD)) {
        obs.sentAt = performance.now()
        obs.requestId = requestId
      }
    })
  )
}
/** Captures the active observer so a fallback retry or queued callback resets and re-enters it. */
export function captureRpcDispatchScope() {
  const obs = observations.getStore()
  return (
    obs && {
      run: <T>(fn: () => T) => observations.run(obs, fn),
      reset: () => void (!obs.settled && (obs.sentAt = obs.requestId = undefined)),
      wrapQueued: <T>(fn: () => Promise<T>) => {
        obs.queuedAt = performance.now()
        return () => observations.run(obs, () => ((obs.dequeuedAt = performance.now()), fn()))
      }
    }
  )
}
export async function observeRpcDispatch<T>(obs: RpcDispatchObservation, fn: () => Promise<T>) {
  try {
    return await observations.run(obs, fn)
  } finally {
    obs.settled = true
  }
}
