import { isDispatchMutationMessageType } from '../../rpc-contract/orchestration/orchestration-params'
import { ORCHESTRATION_WORKER_INTERRUPT_RUNTIME_CAPABILITY } from '../orchestration-runtime-capabilities'

export const WORKER_INTERRUPT_UNSUPPORTED =
  'The Orca running the worker cannot interrupt it yet. Update Orca or use orchestration send without --interrupt to queue the message.'

export function isWorkerInterruptSend(method: string, params: unknown): boolean {
  return (
    method === 'orchestration.send' &&
    typeof params === 'object' &&
    params !== null &&
    'interrupt' in params &&
    params.interrupt === true
  )
}

export function supportsWorkerInterrupt(status: unknown): boolean {
  return (
    typeof status === 'object' &&
    status !== null &&
    'capabilities' in status &&
    Array.isArray(status.capabilities) &&
    status.capabilities.includes(ORCHESTRATION_WORKER_INTERRUPT_RUNTIME_CAPABILITY)
  )
}

export type WorkerInterruptReceipt = {
  state: 'interrupted' | 'idle' | 'unconfirmed'
  message: string
}

export function workerInterruptSendRefusal(params: {
  interrupt?: boolean
  to?: string
  type?: string
  on?: string
  onClient?: string
  item?: string
  chat?: string
}): string | undefined {
  if (!params.interrupt) {
    return undefined
  }
  if (!params.to?.startsWith('dispatch:') || params.to === 'dispatch:') {
    return 'Only a worker Dispatch can be interrupted. Use orca orchestration send --to dispatch:<id> --interrupt --subject <text>.'
  }
  if (params.on || params.onClient || params.item || params.chat) {
    return 'Interrupt acts on the active Dispatch. Use orca orchestration send --to dispatch:<id> --interrupt --subject <text> on the Orca that owns it.'
  }
  if (isDispatchMutationMessageType(params.type)) {
    return 'To interrupt a worker, use orca orchestration send --to dispatch:<id> --interrupt --subject <text> with an ordinary message.'
  }
  return undefined
}
