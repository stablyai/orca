import type { JoinablePoolSize } from './worker-join-contract'
import {
  podSizeCovers,
  podSlots,
  samePodSize,
  type OnDemandPoolSettings
} from './pool-on-demand-settings'

/** starting: made, not yet ready; running: ready; failed: ended or will not start (deleted). */
export type PoolPodPhase = 'starting' | 'running' | 'failed'

/** Why a pod is not running yet, as the manager read it from Kubernetes. */
export type PoolPodProblem = { kind: 'no-room' | 'image' | 'crash' | 'other'; message: string }

/** One pod of the pool, as the manager reports it (by its labels and status). */
export type ObservedPoolPod = {
  name: string
  phase: PoolPodPhase
  size: JoinablePoolSize
  createdAtMs: number
  /** The persistent volume it mounts; null: temporary disk. */
  volume: string | null
  /** A worker ran on it since it was made or last freed. */
  used: boolean
  /** The start it was made for; null: a warm pod. */
  demand: string | null
  problem: PoolPodProblem | null
  /** sha256 of its one-time join token (the manager made it); the planner ignores it. */
  tokenHash?: string | null
}

/** The pod's joined member, as the coordinator sees it. */
export type PoolPodMember = {
  connected: boolean
  /** When its tunnel closed, while it is closed. */
  disconnectedSinceMs: number | null
  /** Work runs there (never timed out, however long it runs without a report). */
  busy: boolean
  /** Agents and jobs running there now. */
  agents: number
  /** Its worker finished and stays open for a follow-up, since then; null otherwise. */
  keptOpenSinceMs: number | null
}

/** A start waiting for a pod of this size (volume: the persistent volume of its earlier host). */
export type PoolDemand = {
  key: string
  size: JoinablePoolSize
  sinceMs: number
  volume: string | null
}

export type PoolPlanInput = {
  settings: OnDemandPoolSettings
  defaultSize: JoinablePoolSize
  persistence: boolean
  pods: readonly ObservedPoolPod[]
  /** By pod name; absent: the pod has not joined (or its member was forgotten). */
  members: ReadonlyMap<string, PoolPodMember>
  demands: readonly PoolDemand[]
  nowMs: number
  /** Kept volumes no pod mounts (onRetire: reuse): a new pod takes one before a volume is made. */
  freeVolumes?: readonly string[]
  /** Agents one pod runs at once; null/absent: Auto by the pod's size (see podSlots). */
  agentsPerPod?: number | null
}

/** volume 'new': a fresh persistent volume named after the pod; a name: that kept volume. */
export type PoolPodCreate = {
  size: JoinablePoolSize
  demand: string | null
  volume: string | null
}

export type PoolPlanStatus = {
  busy: number
  idle: number
  starting: number
  max: number
  queued: number
}

export type PoolPlan = {
  create: PoolPodCreate[]
  delete: { name: string; reason: string }[]
  /** Pods whose worker started: marked used. */
  markUsed: string[]
  /** Used pods kept as warm pods: their worker's files are cleaned, then they are unmarked. */
  free: string[]
  /** Starts waiting for room (max pods or the pool's totals), oldest first. */
  queued: string[]
  status: PoolPlanStatus
}

/** A pod that never joins this long after it was made is treated as crashed. */
export const POD_JOIN_GRACE_MS = 10 * 60_000
/** A joined pod whose member stays disconnected this long is gone. */
export const POD_LOST_GRACE_MS = 2 * 60_000

type Totals = { pods: number; cpu: number; memoryMib: number }

function fits(settings: OnDemandPoolSettings, totals: Totals, size: JoinablePoolSize): boolean {
  return (
    totals.pods + 1 <= settings.maxPods &&
    (settings.totalCpu === null || totals.cpu + size.cpu <= settings.totalCpu) &&
    (settings.totalMemoryMib === null ||
      totals.memoryMib + size.memoryMib <= settings.totalMemoryMib)
  )
}

function add(totals: Totals, size: JoinablePoolSize, sign = 1): Totals {
  return {
    pods: totals.pods + sign,
    cpu: totals.cpu + sign * size.cpu,
    memoryMib: totals.memoryMib + sign * size.memoryMib
  }
}

/** A finished worker kept open keeps its pod (and its files) until the pool's idle timeout. */
function keptOpen(member: PoolPodMember, input: PoolPlanInput): boolean {
  const idleMs = input.settings.idleTimeoutMinutes * 60_000
  return (
    member.keptOpenSinceMs !== null && idleMs > 0 && input.nowMs - member.keptOpenSinceMs < idleMs
  )
}

/** Why a pod goes now, or null to keep it. */
function deadReason(
  pod: ObservedPoolPod,
  member: PoolPodMember | undefined,
  input: PoolPlanInput
): string | null {
  const age = input.nowMs - pod.createdAtMs
  if (pod.phase === 'failed') {
    return pod.problem?.message ?? 'it ended'
  }
  if (!member) {
    // A pod that cannot be scheduled waits for room while its start waits; any other that never joins is reaped.
    if (pod.problem?.kind === 'no-room') {
      return pod.demand !== null && !input.demands.some((d) => d.key === pod.demand)
        ? 'its start is gone'
        : null
    }
    return age > POD_JOIN_GRACE_MS ? 'it never joined' : null
  }
  if (
    !member.connected &&
    member.disconnectedSinceMs !== null &&
    input.nowMs - member.disconnectedSinceMs > POD_LOST_GRACE_MS
  ) {
    return 'its member is gone'
  }
  return null
}

function newestFirst(pods: readonly ObservedPoolPod[]): ObservedPoolPod[] {
  return [...pods].sort((a, b) => b.createdAtMs - a.createdAtMs)
}

/**
 * One reconcile step of an on-demand pool: which pods to make and delete so that every waiting
 * start gets a pod of its size, `minIdle` free agent slots stay ready, and the pool stays within
 * its max pods and totals. Pure: the manager applies the plan and the next step sees the result.
 */
export function planPoolPods(input: PoolPlanInput): PoolPlan {
  const { settings, defaultSize, persistence } = input
  // A volume a start waits to come back on, or one a pod mounts, is never handed to another pod.
  const spare = (input.freeVolumes ?? []).filter(
    (v) => !input.demands.some((d) => d.volume === v) && !input.pods.some((p) => p.volume === v)
  )
  const newVolume = (): string | null => (persistence ? (spare.shift() ?? 'new') : null)
  const plan: PoolPlan = {
    create: [],
    delete: [],
    markUsed: [],
    free: [],
    queued: [],
    status: { busy: 0, idle: 0, starting: 0, max: settings.maxPods, queued: 0 }
  }
  let totals: Totals = { pods: 0, cpu: 0, memoryMib: 0 }
  const idle: ObservedPoolPod[] = []
  const starting: ObservedPoolPod[] = []
  /** Joined pods with agents on them (or a finished one kept open). */
  const busyOpen: ObservedPoolPod[] = []
  for (const pod of input.pods) {
    const member = input.members.get(pod.name)
    const dead = deadReason(pod, member, input)
    if (dead) {
      plan.delete.push({ name: pod.name, reason: dead })
      continue
    }
    totals = add(totals, pod.size)
    if (member?.busy) {
      plan.status.busy++
      busyOpen.push(pod)
      if (!pod.used) {
        plan.markUsed.push(pod.name)
      }
    } else if (member?.connected && keptOpen(member, input)) {
      plan.status.busy++
      busyOpen.push(pod)
    } else if (member?.connected) {
      idle.push(pod)
    } else {
      starting.push(pod)
    }
  }
  // Free agent slots per pod: a start takes one on a pod that holds it before a pod is made.
  const slotsOf = (size: JoinablePoolSize) => podSlots(size, input.agentsPerPod)
  const room = new Map<string, number>()
  for (const pod of [...idle, ...starting]) {
    room.set(pod.name, slotsOf(pod.size))
  }
  for (const pod of busyOpen) {
    const member = input.members.get(pod.name)
    room.set(pod.name, slotsOf(pod.size) - Math.max(1, member?.agents ?? 1))
  }
  const takeSlot = (pod: ObservedPoolPod) => room.set(pod.name, (room.get(pod.name) ?? 0) - 1)
  const hasRoom = (pod: ObservedPoolPod) => (room.get(pod.name) ?? 0) > 0
  const takenIdle = new Set<string>()
  const takenStarting = new Set<string>()
  const ordered = [...input.demands].sort((a, b) => a.sinceMs - b.sinceMs)
  // A pod made for a start keeps a slot for it, whatever came first.
  const waiting: PoolDemand[] = []
  for (const demand of ordered) {
    const own = starting.find((pod) => pod.demand === demand.key && hasRoom(pod))
    if (own) {
      takeSlot(own)
      takenStarting.add(own.name)
    } else {
      waiting.push(demand)
    }
  }
  // Oldest starts first: a free slot on a joined pod that holds it, else on a pod being made.
  const unmet: PoolDemand[] = []
  for (const demand of waiting) {
    const fitsPod = (pod: ObservedPoolPod, clean: boolean) =>
      hasRoom(pod) &&
      podSizeCovers(pod.size, demand.size) &&
      (demand.volume === null ? !clean || !(persistence && pod.used) : pod.volume === demand.volume)
    const ready =
      idle.find((pod) => fitsPod(pod, true)) ?? busyOpen.find((pod) => fitsPod(pod, false))
    if (ready) {
      takeSlot(ready)
      if (idle.includes(ready)) {
        takenIdle.add(ready.name)
      }
      continue
    }
    const made = starting.find((pod) => fitsPod(pod, true))
    if (made) {
      takeSlot(made)
      takenStarting.add(made.name)
      continue
    }
    unmet.push(demand)
  }
  const doomed = (pod: ObservedPoolPod, reason: string) => {
    plan.delete.push({ name: pod.name, reason })
    totals = add(totals, pod.size, -1)
  }
  // minIdle counts free agent slots: those left on pods with agents or taken by a start come first.
  const freeOn = (pods: readonly ObservedPoolPod[]) =>
    pods
      .filter((pod) => podSizeCovers(pod.size, defaultSize))
      .reduce((t, pod) => t + Math.max(0, room.get(pod.name) ?? 0), 0)
  let warm = freeOn([
    ...busyOpen,
    ...idle.filter((pod) => takenIdle.has(pod.name)),
    ...starting.filter((pod) => takenStarting.has(pod.name))
  ])
  // Warm pods being made that no start took; beyond minIdle, those stuck without room go.
  const warmStarting: ObservedPoolPod[] = []
  const oldestWarmFirst = starting
    .filter((p) => !takenStarting.has(p.name) && p.demand === null)
    .sort((a, b) => a.createdAtMs - b.createdAtMs)
  for (const pod of oldestWarmFirst) {
    if (warm >= settings.minIdle && pod.problem?.kind === 'no-room') {
      doomed(pod, 'more idle pods than the pool keeps')
      continue
    }
    warmStarting.push(pod)
    warm += slotsOf(pod.size)
  }
  // Idle pods no start takes: kept warm while below minIdle (default size, clean disk), else deleted.
  const keptWarm: ObservedPoolPod[] = []
  for (const pod of idle) {
    if (takenIdle.has(pod.name)) {
      continue
    }
    const reusable = samePodSize(pod.size, defaultSize) && !(persistence && pod.used)
    if (reusable && warm < settings.minIdle) {
      warm += slotsOf(pod.size)
      keptWarm.push(pod)
      continue
    }
    doomed(pod, reusable ? 'more idle pods than the pool keeps' : 'its worker ended')
  }
  // A waiting start no warm pod fits comes before warm pods: they make room for it, newest first.
  const evictable = newestFirst([...keptWarm, ...warmStarting])
  const made: { create: PoolPodCreate; room: number }[] = []
  for (const demand of unmet) {
    // A fresh start rides on a pod this plan makes while it has a free slot.
    const shared =
      demand.volume === null
        ? made.find((m) => m.room > 0 && podSizeCovers(m.create.size, demand.size))
        : undefined
    if (shared) {
      shared.room--
      continue
    }
    const roomIfAllGo = evictable.reduce((t, pod) => add(t, pod.size, -1), totals)
    while (!fits(settings, totals, demand.size) && fits(settings, roomIfAllGo, demand.size)) {
      const pod = evictable.shift()
      if (!pod) {
        break
      }
      doomed(pod, 'room for a waiting start')
      warm -= slotsOf(pod.size)
    }
    if (!fits(settings, totals, demand.size)) {
      plan.queued.push(demand.key)
      continue
    }
    totals = add(totals, demand.size)
    const create = { size: demand.size, demand: demand.key, volume: demand.volume ?? newVolume() }
    plan.create.push(create)
    made.push({ create, room: slotsOf(demand.size) - 1 })
  }
  const deleted = new Set(plan.delete.map((d) => d.name))
  plan.free = keptWarm.filter((pod) => pod.used && !deleted.has(pod.name)).map((pod) => pod.name)
  warm += made
    .filter((m) => podSizeCovers(m.create.size, defaultSize))
    .reduce((t, m) => t + Math.max(0, m.room), 0)
  // Queued starts come before new warm pods.
  while (
    plan.queued.length === 0 &&
    warm < settings.minIdle &&
    fits(settings, totals, defaultSize)
  ) {
    warm += slotsOf(defaultSize)
    totals = add(totals, defaultSize)
    plan.create.push({ size: defaultSize, demand: null, volume: newVolume() })
  }
  plan.status = {
    busy: plan.status.busy,
    idle: idle.filter((pod) => !deleted.has(pod.name)).length,
    starting: starting.filter((pod) => !deleted.has(pod.name)).length + plan.create.length,
    max: settings.maxPods,
    queued: plan.queued.length
  }
  return plan
}
