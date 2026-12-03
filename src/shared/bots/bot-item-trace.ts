import {
  botItemLinksOnePerChain,
  type BotItem,
  type BotItemLinkView,
  type BotItemWorkerState
} from './bot-items'

export type BotItemTraceWorker = Extract<BotItemLinkView, { kind: 'dispatch' }>
type Automation = Extract<BotItemLinkView, { kind: 'automation' }>

type Wait =
  | { kind: 'none' | 'owner' | 'external' | 'usage-limit' | 'unverified' }
  | { kind: 'dispatch'; ref: string; worker: BotItemTraceWorker | undefined }
  | { kind: 'automation'; ref: string; automation: Automation | undefined }

export function botItemTraceWorkerState(
  worker: BotItemTraceWorker
): BotItemWorkerState | 'never-started' | 'interrupted' {
  return worker.neverStarted ? 'never-started' : worker.interrupted ? 'interrupted' : worker.state
}

function waitOf(item: BotItem, links: readonly BotItemLinkView[]): Wait {
  if (item.status === 'needs_you') {
    return { kind: 'owner' }
  }
  if (item.status !== 'waiting') {
    return { kind: 'none' }
  }
  const target = item.wait?.target
  if (target === 'external' || target === 'usage-limit') {
    return { kind: target }
  }
  if (target?.startsWith('dispatch:')) {
    const ref = target.slice('dispatch:'.length)
    const worker = links.find((link) => link.kind === 'dispatch' && link.ref === ref)
    return { kind: 'dispatch', ref, worker: worker?.kind === 'dispatch' ? worker : undefined }
  }
  if (target?.startsWith('automation:')) {
    const ref = target.slice('automation:'.length)
    const automation = links.find((link) => link.kind === 'automation' && link.ref === ref)
    return {
      kind: 'automation',
      ref,
      automation: automation?.kind === 'automation' ? automation : undefined
    }
  }
  return { kind: 'unverified' }
}

export function botItemTrace(item: BotItem): {
  wait: Wait
  executor: BotItemTraceWorker | undefined
  linkedCount: number
  needsBotCheck: boolean
} {
  const wait = waitOf(item, item.links)
  const workers = botItemLinksOnePerChain(item.links).filter((link) => link.kind === 'dispatch')
  const executor =
    wait.kind === 'dispatch' ? wait.worker : workers.length === 1 ? workers[0] : undefined
  const state = executor && botItemTraceWorkerState(executor)
  const needsBotCheck =
    wait.kind === 'dispatch'
      ? state !== 'working'
      : wait.kind === 'automation'
        ? !wait.automation?.active
        : wait.kind === 'unverified' ||
          (item.status === 'working' &&
            workers.length > 0 &&
            !workers.some((link) => botItemTraceWorkerState(link) === 'working'))
  return { wait, executor, linkedCount: workers.length, needsBotCheck }
}
