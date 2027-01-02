import type { AgentStatusOrchestrationContext } from '../agent-status/contracts/agent-status-types'
import { orchestrationFleetAttentionEqual } from './fleet/orchestration-fleet-attention'

type Context = AgentStatusOrchestrationContext
type Contexts = Record<string, Context>
type ReplyFields = {
  agentOrchestrationByPaneKey?: Contexts
  agentOrchestrationRevision?: number
  agentOrchestrationDelta?: AgentOrchestrationPublicationDelta
}
type WindowState = { rendererGeneration: string; revision: number; contexts: Contexts }
const EMPTY_KEY_SET: ReadonlySet<string> = new Set()

// Compile-time guard: new fields on AgentStatusOrchestrationContext must update equality/deltas.
type ComparedContextField =
  | 'taskId'
  | 'dispatchId'
  | 'dispatchStatus'
  | 'taskTitle'
  | 'displayName'
  | 'parentTerminalHandle'
  | 'parentPaneKey'
  | 'restoredParentPaneKey'
  | 'coordinatorHandle'
  | 'orchestrationRunId'
  | 'attention'
type UncomparedContextField = Exclude<keyof Context, ComparedContextField>
const everyContextFieldCompared: [UncomparedContextField] extends [never]
  ? true
  : UncomparedContextField = true
void everyContextFieldCompared

function setContext(target: Contexts, key: string, value: Context): void {
  if (key !== '__proto__') {
    target[key] = value
    return
  }
  const descriptor = { value, writable: true, enumerable: true, configurable: true }
  Object.defineProperty(target, key, descriptor)
}

export function orchestrationContextsEqual(a: Context, b: Context): boolean {
  return (
    a === b ||
    (a.taskId === b.taskId &&
      a.dispatchId === b.dispatchId &&
      a.dispatchStatus === b.dispatchStatus &&
      a.taskTitle === b.taskTitle &&
      a.displayName === b.displayName &&
      a.parentTerminalHandle === b.parentTerminalHandle &&
      a.parentPaneKey === b.parentPaneKey &&
      a.restoredParentPaneKey === b.restoredParentPaneKey &&
      a.coordinatorHandle === b.coordinatorHandle &&
      a.orchestrationRunId === b.orchestrationRunId &&
      orchestrationFleetAttentionEqual(a.attention, b.attention))
  )
}

export function reconcileOrchestrationContextMap(
  previous: Contexts,
  next: Contexts
): { contexts: Contexts; changed: boolean } {
  if (previous === next) {
    return { contexts: previous, changed: false }
  }
  const reconciled: Contexts = {}
  let changed = false
  for (const key in next) {
    if (Object.hasOwn(next, key)) {
      const existing = Object.hasOwn(previous, key) ? previous[key] : undefined
      const kept =
        existing && orchestrationContextsEqual(existing, next[key]) ? existing : next[key]
      setContext(reconciled, key, kept)
      changed ||= kept !== existing
    }
  }
  if (!changed) {
    for (const key in previous) {
      if (Object.hasOwn(previous, key) && !Object.hasOwn(next, key)) {
        changed = true
        break
      }
    }
  }
  return { contexts: changed ? reconciled : previous, changed }
}

export type AgentOrchestrationPublicationDelta = {
  readonly baseRevision: number
  readonly revision: number
  readonly set?: Contexts
  readonly delete?: readonly string[]
}

export function encodeAgentOrchestrationDelta(
  baseRevision: number,
  previous: Contexts,
  revision: number,
  next: Contexts
): AgentOrchestrationPublicationDelta | null {
  let nextCount = 0
  let changedCount = 0
  let set: Contexts | undefined
  for (const key in next) {
    if (Object.hasOwn(next, key)) {
      nextCount += 1
      const existing = Object.hasOwn(previous, key) ? previous[key] : undefined
      if (!existing || !orchestrationContextsEqual(existing, next[key])) {
        set ??= {}
        setContext(set, key, next[key])
        changedCount += 1
      }
    }
  }
  let deleted: string[] | undefined
  for (const key in previous) {
    if (Object.hasOwn(previous, key) && !Object.hasOwn(next, key)) {
      deleted ??= []
      deleted.push(key)
      changedCount += 1
    }
  }
  if (changedCount > 0 && (nextCount === 0 || changedCount * 2 >= nextCount)) {
    return null
  }
  return {
    baseRevision,
    revision,
    ...(set ? { set } : {}),
    ...(deleted ? { delete: deleted } : {})
  }
}

export function applyAgentOrchestrationDelta(
  base: Contexts,
  baseRevision: number,
  delta: AgentOrchestrationPublicationDelta
): { contexts: Contexts; changedKeys: ReadonlySet<string> } | null {
  if (baseRevision !== delta.baseRevision) {
    return null
  }
  if (!delta.set && !delta.delete?.length) {
    return { contexts: base, changedKeys: EMPTY_KEY_SET }
  }
  const next: Contexts = { ...base }
  const changedKeys = new Set<string>()
  for (const key of delta.delete ?? []) {
    if ((!delta.set || !Object.hasOwn(delta.set, key)) && Object.hasOwn(next, key)) {
      delete next[key]
      changedKeys.add(key)
    }
  }
  for (const key in delta.set) {
    if (Object.hasOwn(delta.set, key)) {
      const existing = Object.hasOwn(next, key) ? next[key] : undefined
      if (!existing || !orchestrationContextsEqual(existing, delta.set[key])) {
        setContext(next, key, delta.set[key])
        changedKeys.add(key)
      }
    }
  }
  return { contexts: changedKeys.size > 0 ? next : base, changedKeys }
}

export class WindowAgentOrchestrationDeltaEncoder {
  private readonly lastByWindow = new Map<number, WindowState>()

  encodeReply<T extends ReplyFields>(
    windowId: number,
    rendererGeneration: string,
    base: number | undefined,
    result: T,
    onFirstTrack?: () => void
  ): Omit<T, 'agentOrchestrationByPaneKey'> & ReplyFields {
    const { agentOrchestrationRevision: revision, agentOrchestrationByPaneKey: next } = result
    if (next === undefined || revision === undefined) {
      if (revision === undefined || revision !== base) {
        this.lastByWindow.delete(windowId)
      }
      return result
    }
    const lastSent = this.lastByWindow.get(windowId)
    const delta =
      lastSent && lastSent.rendererGeneration === rendererGeneration && base === lastSent.revision
        ? encodeAgentOrchestrationDelta(lastSent.revision, lastSent.contexts, revision, next)
        : null
    if (!lastSent) {
      onFirstTrack?.()
    }
    this.lastByWindow.set(windowId, { rendererGeneration, revision, contexts: next })
    if (!delta) {
      return result
    }
    const { agentOrchestrationByPaneKey: _m, ...rest } = result
    void _m
    return { ...rest, agentOrchestrationDelta: delta }
  }

  deleteWindow(windowId: number): void {
    this.lastByWindow.delete(windowId)
  }
}
