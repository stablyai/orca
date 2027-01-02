import type { JoinablePoolSize } from './worker-join-contract'
import type { PoolVolumeOnRetire } from './pool-on-demand-settings'
import type { ObservedPoolPod, PoolPlanStatus, PoolPodCreate } from './pool-pod-plan'

/** The chart values an on-demand pool's manager runs with (helm sets them, Orca cannot). */
export type PoolChartValues = {
  /** repository@sha256:... of the worker pods. */
  image: string
  chartVersion: string
  namespace: string
  persistence: boolean
  /** What a retired pod's volume does (persistence.onRetire); absent from older managers: reuse. */
  volumeRetire?: PoolVolumeOnRetire
  /** The chart's agentsPerPod; null or absent: Auto (by the pod's size). The pool's own setting wins. */
  agentsPerPod?: number | null
  storageClass: string | null
  storageGib: number
  managerCpu: number
  managerMemoryMib: number
  networkPolicy: boolean
}

/** One sync with the manager: what to change now; it answers with the pods it sees after. */
export type PoolManagerSyncParams = {
  pool: string
  create: PoolPodCreate[]
  delete: string[]
  /** true: a worker runs there; false: its worker's files were cleaned and it is warm again. */
  mark: { name: string; used: boolean }[]
  /** Persistent volumes whose host is gone for good (its member removed, or onRetire: delete). */
  deleteVolumes?: string[]
}

export type PoolManagerSyncResult = {
  pods: ObservedPoolPod[]
  chart: PoolChartValues
  /** The pool's persistent volumes, but those a pod being deleted still mounts (absent without persistence). */
  volumes?: string[]
  /** Volumes a pod being deleted still mounts: neither free nor gone yet. */
  leavingVolumes?: string[]
  /** Changes Kubernetes refused this time (e.g. quota), each with its pod. */
  errors: string[]
}

/** One pod in the pool's Fleet card. */
export type PoolManagerPod = {
  name: string
  state: 'busy' | 'idle' | 'starting' | 'waiting-room' | 'failed'
  size: JoinablePoolSize
  problem: string | null
  /** Agents running there, and how many it may run at once (absent from older coordinators). */
  agents?: number
  slots?: number
}

/** What the coordinator knows of an on-demand pool's manager. */
export type PoolManagerStatus = {
  connected: boolean
  chart: PoolChartValues | null
  pods: PoolManagerPod[]
  counts: PoolPlanStatus
  lastSyncAt: string | null
  lastError: string | null
}
