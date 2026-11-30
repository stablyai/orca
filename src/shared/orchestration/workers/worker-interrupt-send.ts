import { isDispatchMutationMessageType } from '../../rpc-contract/orchestration/orchestration-params'

export type WorkerInterruptReceipt = {
  state: 'interrupted' | 'idle'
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
