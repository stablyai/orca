import { createListenerSet } from '../../collections/listener-set'

const customAcpLabels = new Map<string, string>()
const customCliLabels = new Map<string, string>()
const registeredStructuredLabels = new Map<string, string>()
const listeners = createListenerSet()
let version = 0

function replaceMap(target: Map<string, string>, next: ReadonlyMap<string, string>): boolean {
  if (target.size === next.size) {
    let same = true
    for (const [key, value] of next) {
      if (target.get(key) !== value) {
        same = false
        break
      }
    }
    if (same) {
      return false
    }
  }
  target.clear()
  for (const [key, value] of next) {
    target.set(key, value)
  }
  return true
}

function notifyIfChanged(changed: boolean): void {
  if (!changed) {
    return
  }
  version += 1
  listeners.notify()
}

export function syncCustomAcpAgentLabels(
  agents: readonly { id: string; name: string }[] | undefined
): void {
  const next = new Map<string, string>()
  for (const entry of agents ?? []) {
    const id = entry.id.trim()
    const name = entry.name.trim()
    if (id && name) {
      next.set(id, name)
    }
  }
  notifyIfChanged(replaceMap(customAcpLabels, next))
}

export function syncCustomCliAgentLabels(
  agents: readonly { id: string; name: string }[] | undefined
): void {
  const next = new Map<string, string>()
  for (const entry of agents ?? []) {
    const id = entry.id.trim()
    const name = entry.name.trim()
    if (id && name) {
      next.set(id, name)
    }
  }
  notifyIfChanged(replaceMap(customCliLabels, next))
}

export function syncRegisteredStructuredAgentLabels(
  agents: readonly { agent: string; displayName?: string }[]
): void {
  const next = new Map<string, string>()
  for (const entry of agents) {
    const id = entry.agent.trim()
    const name = entry.displayName?.trim()
    if (id && name && !next.has(id)) {
      next.set(id, name)
    }
  }
  notifyIfChanged(replaceMap(registeredStructuredLabels, next))
}

export function resolveCustomAgentLabel(agentId: string): string | null {
  return (
    customAcpLabels.get(agentId) ??
    customCliLabels.get(agentId) ??
    registeredStructuredLabels.get(agentId) ??
    null
  )
}

export function isRegisteredCustomAgentId(agentId: string): boolean {
  return (
    customAcpLabels.has(agentId) ||
    customCliLabels.has(agentId) ||
    registeredStructuredLabels.has(agentId)
  )
}

export function customAgentLabelsVersion(): number {
  return version
}

export const subscribeCustomAgentLabels = listeners.subscribe
