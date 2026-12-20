import type {
  AutomaticAccountSwitchProvider,
  AutomaticAccountSwitchSettings
} from './host-owned-settings'

export const MAX_HANDLED_SWITCH_CUTS = 64

export function finiteTimestamp(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}
const HANDLED_SWITCH_WALK_MARKER = ':walk:{'

export type ParsedHandledSwitchWalk = {
  cutId: string
  out: string[]
  stop: boolean
}

export function parseHandledSwitchWalkEntry(entry: string): ParsedHandledSwitchWalk | null {
  for (
    let index = entry.lastIndexOf(HANDLED_SWITCH_WALK_MARKER);
    index > 0;
    index = entry.lastIndexOf(HANDLED_SWITCH_WALK_MARKER, index - 1)
  ) {
    try {
      const parsed: unknown = JSON.parse(entry.slice(index + ':walk:'.length))
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        continue
      }
      const keys = Object.keys(parsed)
      if (!keys.every((k) => k === 'out' || k === 'stop')) {
        continue
      }
      const rawOut: unknown = Reflect.get(parsed, 'out')
      const rawStop: unknown = Reflect.get(parsed, 'stop')
      if (
        !Array.isArray(rawOut) ||
        !rawOut.every((id): id is string => typeof id === 'string') ||
        (rawStop !== undefined && typeof rawStop !== 'boolean')
      ) {
        continue
      }
      return {
        cutId: entry.slice(0, index),
        out: [...new Set(rawOut)],
        stop: rawStop === true
      }
    } catch {
      continue
    }
  }
  return null
}

export function formatHandledSwitchWalkEntry(
  cutId: string,
  out: readonly string[],
  stop = false
): string {
  const unique = [...new Set(out)]
  return `${cutId}:walk:${JSON.stringify(stop ? { out: unique, stop: true } : { out: unique })}`
}

export function readHandledSwitchRoot(
  handled: ReadonlySet<string>,
  cutId: string
): { present: boolean; stopped: boolean; visited: Set<string> } {
  let present = handled.has(cutId)
  let stopped = handled.has(`${cutId}:stop`)
  const visited = new Set<string>()
  const outPrefix = `${cutId}:out:`
  const walkPrefix = `${cutId}${HANDLED_SWITCH_WALK_MARKER}`
  for (const entry of handled) {
    if (entry.startsWith(outPrefix)) {
      visited.add(entry.slice(outPrefix.length))
    } else if (entry.startsWith(walkPrefix)) {
      const walk = parseHandledSwitchWalkEntry(entry)
      if (walk && walk.cutId === cutId) {
        present = true
        if (walk.stop) {
          stopped = true
        }
        for (const id of walk.out) {
          visited.add(id)
        }
      }
    }
  }
  return { present, stopped, visited }
}

/** Merges incoming handled cut entries while keeping each walk root in one replaceable FIFO entry. */
export function mergeAutomaticAccountSwitchHandledCuts(
  existing: ReadonlySet<string>,
  incoming: readonly string[]
): string[] {
  let entries = [...existing]
  const walkRoots = new Set<string>()
  for (const entry of entries) {
    const parsed = parseHandledSwitchWalkEntry(entry)
    if (parsed) {
      walkRoots.add(parsed.cutId)
    }
  }
  const replaceWalkRoot = (cutId: string, addOut: readonly string[], addStop: boolean) => {
    const mergedOut = new Set<string>()
    let stopped = addStop
    const outPrefix = `${cutId}:out:`
    const walkPrefix = `${cutId}${HANDLED_SWITCH_WALK_MARKER}`
    const stopEntry = `${cutId}:stop`
    entries = entries.filter((entry) => {
      if (entry === cutId) {
        return false
      }
      if (entry === stopEntry) {
        stopped = true
        return false
      }
      if (entry.startsWith(outPrefix)) {
        mergedOut.add(entry.slice(outPrefix.length))
        return false
      }
      if (entry.startsWith(walkPrefix)) {
        const parsed = parseHandledSwitchWalkEntry(entry)
        if (parsed && parsed.cutId === cutId) {
          if (parsed.stop) {
            stopped = true
          }
          for (const id of parsed.out) {
            mergedOut.add(id)
          }
          return false
        }
      }
      return true
    })
    for (const id of addOut) {
      mergedOut.add(id)
    }
    walkRoots.add(cutId)
    entries.push(formatHandledSwitchWalkEntry(cutId, [...mergedOut], stopped))
  }
  for (const id of incoming) {
    const walk = parseHandledSwitchWalkEntry(id)
    if (walk) {
      replaceWalkRoot(walk.cutId, walk.out, walk.stop)
      continue
    }
    if (id.endsWith(':stop')) {
      const root = id.slice(0, -':stop'.length)
      if (walkRoots.has(root)) {
        replaceWalkRoot(root, [], true)
        continue
      }
    }
    let matchedOutRoot: string | undefined
    for (const root of walkRoots) {
      if (id.startsWith(`${root}:out:`)) {
        matchedOutRoot = root
        break
      }
    }
    if (matchedOutRoot !== undefined) {
      replaceWalkRoot(matchedOutRoot, [id.slice(matchedOutRoot.length + ':out:'.length)], false)
      continue
    }
    if (walkRoots.has(id)) {
      replaceWalkRoot(id, [], false)
      continue
    }
    if (!entries.includes(id)) {
      entries.push(id)
    }
  }
  return entries.slice(-MAX_HANDLED_SWITCH_CUTS)
}

export function readAutomaticAccountSwitchHandledCuts(
  settings: Pick<AutomaticAccountSwitchSettings, 'automaticAccountSwitchHandledCuts'>,
  provider: AutomaticAccountSwitchProvider
): Set<string> {
  const raw = settings.automaticAccountSwitchHandledCuts?.[provider]
  return new Set(Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : [])
}
export function restoreAutomaticAccountSwitchProviderMap<T>(
  current: Partial<Record<AutomaticAccountSwitchProvider, T>> | undefined,
  provider: AutomaticAccountSwitchProvider,
  previous: T | undefined
): Partial<Record<AutomaticAccountSwitchProvider, T>> | undefined {
  const next = { ...current }
  if (previous === undefined) {
    delete next[provider]
  } else {
    next[provider] = previous
  }
  return Object.keys(next).length > 0 ? next : undefined
}
