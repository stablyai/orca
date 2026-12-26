import type { HostTrustTier, WorkWeight } from './host-registry-contract'
import type { PoolBudget, PoolHeadroom, PoolSize } from './host-pool-limits'

/** An elastic set of hosts a recipe makes on demand (e.g. Kubernetes sandboxes): its members join
 *  the registry like any paired server, labelled pool=<name>. */
export type HostPool = {
  /** What `--on pool=<name>` names. */
  name: string
  /** The checkout whose orca.yaml declares the recipe; its scripts run from there. */
  repoPath: string
  /** An `environmentRecipes` id whose create/resume return an orca-server pairing code. */
  recipeId: string
  /** Members at once, running or suspended. */
  maxMembers: number
  /** Workers (and jobs) one member takes at once; null: no limit, each member's room decides. */
  memberMaxWorkers: number | null
  /** A member with no work for this long is suspended; 0 keeps members running. */
  idleSuspendSeconds: number
  accepts: WorkWeight[]
  labels: Record<string, string>
  /** What every member may receive from the coordinator; none unless the owner set it. */
  trust: HostTrustTier
  /** The recipe as it was when the owner declared the pool; a changed recipe is not run. */
  recipeFingerprint: string
  /** Member sizes per work weight, each made by its own pinned recipe (e.g. one per template).
   *  A pool grows only with sizes and within a quota (its recipe's capacity step) or a budget. */
  sizes?: Partial<Record<WorkWeight, PoolSize>>
  /** The owner's cap on what its running members ask for together. */
  budget?: PoolBudget
}

export const POOL_MEMBER_STATES = [
  'creating',
  'ready',
  'suspending',
  'suspended',
  'resuming',
  'destroying',
  'failed'
] as const
export type PoolMemberState = (typeof POOL_MEMBER_STATES)[number]

export type PoolMember = {
  instanceId: string
  pool: string
  /** The size class it was made as; null for members made before pools had sizes. */
  sizeClass?: WorkWeight | null
  /** Its paired server, once create answered. */
  environmentId: string | null
  state: PoolMemberState
  idleSince: string | null
  lastError: string | null
  updatedAt: string
}

/** waiting: when each start now waiting for room in the pool began, oldest first.
 *  headroom: what its recipe's capacity step reported just now (null: none, or no step). */
export type HostPoolStatus = {
  pool: HostPool
  members: PoolMember[]
  waiting: string[]
  headroom?: PoolHeadroom | null
  /** Why the capacity step could not be read just now. */
  headroomError?: string
}
export type HostPoolListResult = { pools: HostPoolStatus[] }

/** The exit status a create or resume step uses for "no capacity now" (EX_TEMPFAIL). */
export const POOL_NO_CAPACITY_EXIT_CODE = 75
