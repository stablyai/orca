import type { WorkWeight } from './host-registry-contract'
import { formatMib, type WorkNeeds } from './host-resources-contract'

/** What one member of a size class asks for (its pod's requests; memory limit = request), and the
 *  recipe that makes members of that size (e.g. one per SandboxTemplate), pinned like the pool's. */
export type PoolSize = {
  recipeId: string
  recipeFingerprint: string
  cpu: number
  memoryMib: number
  ephemeralMib: number
}

/** The owner's cap on everything a pool's running members ask for together; null: no cap there. */
export type PoolBudget = {
  cpu: number | null
  memoryMib: number | null
  ephemeralMib: number | null
  maxPods: number | null
}

/** Room left by the recipe's capacity step (e.g. a namespace ResourceQuota, hard minus used);
 *  null where it sets no limit. */
export type PoolHeadroom = {
  cpu: number | null
  memoryMib: number | null
  ephemeralMib: number | null
  pods: number | null
  volumes: number | null
}

const BINARY: Record<string, number> = { Ki: 2 ** 10, Mi: 2 ** 20, Gi: 2 ** 30, Ti: 2 ** 40 }
const DECIMAL: Record<string, number> = { k: 1e3, M: 1e6, G: 1e9, T: 1e12, m: 1e-3 }

/** A Kubernetes quantity ("500m", "2", "10Gi", "1G") as a plain number (cores, bytes, count). */
export function parseQuantity(text: string): number | null {
  const match = /^([0-9]+(?:\.[0-9]+)?)([a-zA-Z]{0,2})$/.exec(text.trim())
  if (!match) {
    return null
  }
  const scale = match[2] === '' ? 1 : (BINARY[match[2]] ?? DECIMAL[match[2]])
  return scale === undefined ? null : Number(match[1]) * scale
}

const MIB = 2 ** 20

// Quota keys per dimension; with both a requests.* and a limits.* (or bare) key the tighter wins.
const KEYS: Record<keyof PoolHeadroom, { keys: string[]; perUnit: number }> = {
  cpu: { keys: ['requests.cpu', 'cpu', 'limits.cpu'], perUnit: 1 },
  memoryMib: { keys: ['requests.memory', 'memory', 'limits.memory'], perUnit: MIB },
  ephemeralMib: {
    keys: ['requests.ephemeral-storage', 'ephemeral-storage', 'limits.ephemeral-storage'],
    perUnit: MIB
  },
  pods: { keys: ['pods', 'count/pods'], perUnit: 1 },
  volumes: { keys: ['persistentvolumeclaims', 'count/persistentvolumeclaims'], perUnit: 1 }
}

const DIMENSIONS = ['cpu', 'memoryMib', 'ephemeralMib', 'pods', 'volumes'] as const

function amounts(value: unknown): Record<string, number> {
  if (typeof value !== 'object' || value === null) {
    return {}
  }
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, raw]) => {
      const parsed =
        typeof raw === 'string' || typeof raw === 'number' ? parseQuantity(String(raw)) : null
      return parsed === null ? [] : [[key, parsed]]
    })
  )
}

/**
 * Reads a capacity step's output: one object `{hard, used}` or a list of them (several quotas;
 * the tightest wins), in Kubernetes quantities. Null when the output is not that shape.
 */
export function parsePoolHeadroom(stdout: string): PoolHeadroom | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return null
  }
  const quotas = (Array.isArray(parsed) ? parsed : [parsed]).filter(
    (q): q is { hard?: unknown; used?: unknown } =>
      typeof q === 'object' && q !== null && 'hard' in q
  )
  if (quotas.length === 0) {
    return null
  }
  const headroom: PoolHeadroom = {
    cpu: null,
    memoryMib: null,
    ephemeralMib: null,
    pods: null,
    volumes: null
  }
  for (const quota of quotas) {
    const hard = amounts(quota.hard)
    const used = amounts(quota.used)
    for (const name of DIMENSIONS) {
      const { keys, perUnit } = KEYS[name]
      for (const key of keys) {
        if (hard[key] === undefined) {
          continue
        }
        const left = (hard[key] - (used[key] ?? 0)) / perUnit
        const current = headroom[name]
        headroom[name] = current === null ? left : Math.min(current, left)
      }
    }
  }
  return headroom
}

/** The smallest size class that takes this work: one for its weight whose memory holds its needs. */
export function sizeClassFor(
  sizes: Partial<Record<WorkWeight, PoolSize>> | undefined,
  weight: WorkWeight,
  needs: WorkNeeds
): WorkWeight | null {
  const order: WorkWeight[] = weight === 'light' ? ['light', 'heavy'] : ['heavy']
  return order.find((c) => sizes?.[c] && sizes[c].memoryMib >= needs.ramMib) ?? null
}

export type PoolMemberUse = { sizeClass: WorkWeight | null; running: boolean }

/** Why the pool cannot add (or wake) one member of this size now, naming the limit; null if it can. */
export function poolGrowthRefusal(
  pool: { name: string; budget?: PoolBudget; sizes?: Partial<Record<WorkWeight, PoolSize>> },
  sizeClass: WorkWeight,
  members: readonly PoolMemberUse[],
  headroom: PoolHeadroom | null,
  /** Whether the member already exists (a wake) and so needs no new volume. */
  waking: boolean
): string | null {
  const size = pool.sizes?.[sizeClass]
  if (!size) {
    return `pool ${pool.name} has no ${sizeClass} size`
  }
  // A budget that caps nothing is no budget: it never lets an unbounded pool grow.
  const budget =
    pool.budget && Object.values(pool.budget).some((v) => v !== null) ? pool.budget : null
  if (!budget && !headroom) {
    return `pool ${pool.name} has neither a quota nor a budget, so it does not grow (set one with pool-set)`
  }
  if (headroom) {
    const quota: [number | null, number, string, (n: number) => string][] = [
      [headroom.memoryMib, size.memoryMib, 'memory', formatMib],
      [headroom.cpu, size.cpu, 'cpu', String],
      [headroom.ephemeralMib, size.ephemeralMib, 'ephemeral storage', formatMib],
      [headroom.pods, 1, 'pods', String],
      [waking ? null : headroom.volumes, 1, 'volumes', String]
    ]
    for (const [left, need, what, show] of quota) {
      if (left !== null && need > left) {
        return `namespace quota: ${show(Math.max(0, left))} ${what} left, a ${sizeClass} member needs ${show(need)}`
      }
    }
  }
  if (budget) {
    const running = members.filter((m) => m.running)
    // A member made before sizes (or of a size since removed) counts as the largest size.
    const largest = (pick: (s: PoolSize) => number) =>
      Math.max(0, ...Object.values(pool.sizes ?? {}).map((s) => (s ? pick(s) : 0)))
    const used = (pick: (s: PoolSize) => number) =>
      running.reduce((sum, m) => {
        const of = m.sizeClass ? pool.sizes?.[m.sizeClass] : undefined
        return sum + (of ? pick(of) : largest(pick))
      }, 0)
    const caps: [number | null, number, number, string, (n: number) => string][] = [
      [budget.memoryMib, used((s) => s.memoryMib), size.memoryMib, 'memory', formatMib],
      [budget.cpu, used((s) => s.cpu), size.cpu, 'cpu', String],
      [
        budget.ephemeralMib,
        used((s) => s.ephemeralMib),
        size.ephemeralMib,
        'ephemeral storage',
        formatMib
      ],
      [budget.maxPods, running.length, 1, 'pods', String]
    ]
    for (const [cap, usedNow, need, what, show] of caps) {
      if (cap !== null && usedNow + need > cap) {
        return `pool budget: ${show(usedNow)} of ${show(cap)} ${what} in use, a ${sizeClass} member needs ${show(need)}`
      }
    }
  }
  return null
}
