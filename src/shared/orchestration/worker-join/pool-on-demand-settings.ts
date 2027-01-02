import type { JoinablePool, JoinablePoolSize } from './worker-join-contract'
import type { WorkNeeds } from '../hosts/host-resources-contract'
import type { WorkWeight } from '../hosts/host-registry-contract'

/** fixed: a StatefulSet of long-lived members. on-demand: a manager makes pods as agents need them. */
/** Label of an on-demand pool's manager link: Orca mints it with the install command, never by hand. */
export const POOL_MANAGER_LINK_LABEL = 'orca:pool-manager'

/** Host label marking a joined Orca as the manager of the pool it names; such a host takes no work. */
export const POOL_MANAGER_LABEL = 'orca.dev/pool-manager'

export const JOINABLE_POOL_MODES = ['fixed', 'on-demand'] as const
export type JoinablePoolMode = (typeof JOINABLE_POOL_MODES)[number]

/** The chart's persistence.onRetire: reuse keeps a retired pod's volume for the next pod; delete frees it. */
export const POOL_VOLUME_ON_RETIRE = ['reuse', 'delete'] as const
export type PoolVolumeOnRetire = (typeof POOL_VOLUME_ON_RETIRE)[number]

/** What the manager of an on-demand pool reads from the coordinator; changes apply live. */
export type OnDemandPoolSettings = {
  /** Free agent slots kept ready (on running pods first, else warm default-size pods); 0: pure on-demand. */
  minIdle: number
  /** Pods at once, busy and idle (like a runner's `concurrent`); starts beyond queue. */
  maxPods: number
  /** The largest pod one start may ask for; null: no cap beyond the pool's totals. */
  maxSize: JoinablePoolSize | null
  /** Heavy work gets a pod of at least this size, never a default or warm one; null: off. */
  heavySize?: JoinablePoolSize | null
  /** Caps on what all pods ask for together; null: none. */
  totalCpu: number | null
  totalMemoryMib: number | null
  /** A pod whose worker waits this long with nothing running goes (with persistence its volume stays). */
  idleTimeoutMinutes: number
}

export const RECOMMENDED_POD_SIZE: JoinablePoolSize = {
  cpu: 2,
  memoryMib: 4096,
  ephemeralMib: 10240
}

export const DEFAULT_ON_DEMAND_SETTINGS: OnDemandPoolSettings = {
  minIdle: 1,
  maxPods: 5,
  maxSize: null,
  heavySize: null,
  totalCpu: null,
  totalMemoryMib: null,
  idleTimeoutMinutes: 30
}

/** Pools made before modes were a choice are fixed StatefulSets. */
export function poolMode(pool: Pick<JoinablePool, 'mode'>): JoinablePoolMode {
  return pool.mode ?? 'fixed'
}

export function onDemandSettings(pool: Pick<JoinablePool, 'onDemand'>): OnDemandPoolSettings {
  return { ...DEFAULT_ON_DEMAND_SETTINGS, ...pool.onDemand }
}

/** Memory and disk a pod keeps for Orca itself beside its one worker. */
export const POD_OVERHEAD_MIB = 512
export const POD_DISK_FLOOR_MIB = 1024

/** What one agent takes of an on-demand pod when the pool leaves its agents per pod on Auto. */
export const AGENT_SLOT_CPU = 1
export const AGENT_SLOT_MEMORY_MIB = 2048
export const MAX_POD_SLOTS = 16

/**
 * Agents a pod of this size runs at once: the pool's number (the chart's when the pool says Auto),
 * else one per 1 CPU and 2 GiB of the pod's requests, at least 1. 1 is a pod per agent.
 */
export function podSlots(size: JoinablePoolSize, agentsPerPod: number | null | undefined): number {
  const slots =
    agentsPerPod ??
    Math.min(
      Math.floor(size.cpu / AGENT_SLOT_CPU),
      Math.floor(size.memoryMib / AGENT_SLOT_MEMORY_MIB)
    )
  return Math.max(1, Math.min(MAX_POD_SLOTS, Math.floor(slots)))
}

/** Which of a start's needs it asked for itself (--cpu/--ram/--disk) or got from history. */
export type StartSizeSource = { cpu?: 'explicit'; ram?: 'explicit' | 'observed'; disk?: 'explicit' }

function clamp(value: number, max: number | undefined): number {
  return max === undefined ? value : Math.min(value, max)
}

/**
 * The pod one start gets: what it asked for (--cpu/--ram/--disk), else what that kind of work used
 * here lately, else the pool's default size, never below what its profile needs and never above the
 * pool's per-pod maximum. Pod memory and disk include Orca's own share.
 */
export function podSizeForStart(
  needs: Pick<WorkNeeds, 'cpu' | 'ramMib' | 'diskMib'>,
  source: StartSizeSource,
  defaultSize: JoinablePoolSize,
  maxSize: JoinablePoolSize | null
): JoinablePoolSize {
  const ram = needs.ramMib + POD_OVERHEAD_MIB
  const disk = needs.diskMib + POD_DISK_FLOOR_MIB
  const cpu = source.cpu ? needs.cpu : Math.max(defaultSize.cpu, needs.cpu)
  const memoryMib = source.ram ? ram : Math.max(defaultSize.memoryMib, ram)
  const ephemeralMib = source.disk ? disk : Math.max(defaultSize.ephemeralMib, disk)
  return {
    cpu: clamp(cpu, maxSize?.cpu),
    memoryMib: Math.round(clamp(memoryMib, maxSize?.memoryMib)),
    ephemeralMib: Math.round(clamp(ephemeralMib, maxSize?.ephemeralMib || undefined))
  }
}

/** Each dimension at the larger of the two. */
export const largerPodSize = (a: JoinablePoolSize, b: JoinablePoolSize): JoinablePoolSize => ({
  cpu: Math.max(a.cpu, b.cpu),
  memoryMib: Math.max(a.memoryMib, b.memoryMib),
  ephemeralMib: Math.max(a.ephemeralMib, b.ephemeralMib)
})

/** The per-pod maximum, raised to the heavy size where that is larger; null: no cap. */
export function effectiveMaxSize(
  settings: Pick<OnDemandPoolSettings, 'maxSize' | 'heavySize'>
): JoinablePoolSize | null {
  const { maxSize, heavySize } = settings
  if (!maxSize || !heavySize) {
    return maxSize
  }
  // Disk 0 on the maximum is no disk cap; it stays so.
  return {
    ...largerPodSize(maxSize, heavySize),
    ...(maxSize.ephemeralMib ? {} : { ephemeralMib: 0 })
  }
}

/** The pod one start of this weight gets: heavy work at least the pool's heavy size when it has one. */
export function podSizeForWork(
  weight: WorkWeight,
  needs: Pick<WorkNeeds, 'cpu' | 'ramMib' | 'diskMib'>,
  source: StartSizeSource,
  defaultSize: JoinablePoolSize,
  settings: Pick<OnDemandPoolSettings, 'maxSize' | 'heavySize'>
): JoinablePoolSize {
  if (weight !== 'heavy' || !settings.heavySize) {
    return podSizeForStart(needs, source, defaultSize, settings.maxSize)
  }
  const size = podSizeForStart(needs, source, defaultSize, effectiveMaxSize(settings))
  return largerPodSize(size, settings.heavySize)
}

/** a holds at least b in every dimension (disk 0 means unset: any disk will do). */
export function podSizeCovers(a: JoinablePoolSize, b: JoinablePoolSize): boolean {
  return (
    a.cpu >= b.cpu &&
    a.memoryMib >= b.memoryMib &&
    (b.ephemeralMib === 0 || a.ephemeralMib === 0 || a.ephemeralMib >= b.ephemeralMib)
  )
}

export function samePodSize(a: JoinablePoolSize, b: JoinablePoolSize): boolean {
  return a.cpu === b.cpu && a.memoryMib === b.memoryMib && a.ephemeralMib === b.ephemeralMib
}
