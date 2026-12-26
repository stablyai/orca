import type { HostTrustTier, WorkWeight } from '../hosts/host-registry-contract'
import type {
  JoinablePoolMode,
  OnDemandPoolSettings,
  PoolVolumeOnRetire
} from './pool-on-demand-settings'
import type { PoolManagerStatus } from './pool-manager-contract'

/** Machines ask to become workers of one coordinator with a link it minted; they then dial out to it. */

/** `status.get` capability: this Orca mints join links and accepts worker tunnels. */
export const WORKER_JOIN_CAPABILITY = 'worker-join.v1'

/** host: one machine, single use, short-lived. pool: members of one joinable pool, reusable. */
export const JOIN_LINK_KINDS = ['host', 'pool'] as const
export type JoinLinkKind = (typeof JOIN_LINK_KINDS)[number]

export const HOST_JOIN_LINK_DEFAULT_TTL_SECONDS = 15 * 60
export const HOST_JOIN_LINK_MAX_TTL_SECONDS = 24 * 60 * 60

/** What the owner sees of a link after minting; the secret itself is returned once, never listed. */
export type JoinLinkSummary = {
  id: string
  kind: JoinLinkKind
  /** Set for pool links. */
  pool: string | null
  label: string | null
  /** The trust tier a machine joining with it starts at (never above what the owner set). */
  trust: HostTrustTier
  /** Joins it admitted so far. */
  uses: number
  /** 1 for host links; null for pool links (the pool's seats cap them). */
  maxUses: number | null
  createdAt: string
  expiresAt: string | null
  revokedAt: string | null
}

/** A joinable pool: members deploy themselves (e.g. the downloaded Helm chart) and join with its link. */
export type JoinablePool = {
  name: string
  /** Seats: members joined and not retired. */
  maxMembers: number
  /** Agents one member runs at once; null: Auto (as many as its free RAM, CPU and disk cover). */
  memberMaxWorkers: number | null
  accepts: WorkWeight[]
  labels: Record<string, string>
  trust: HostTrustTier
  /** Pod requests per member (limit = request for memory). */
  size: JoinablePoolSize
  /** `repository@sha256:...`; the chart refuses a tag-only image. */
  image: string
  namespace: string
  /** A volume per pod for workspaces and agent state; false: temporary disk. Absent (older pools): true. */
  persistentStorage?: boolean
  storageClass: string | null
  storageGib: number
  /** on-demand with persistence: what a retired pod's volume does. Absent or null: the chart's reuse. */
  volumeOnRetire?: PoolVolumeOnRetire | null
  /** Absent (older pools): fixed. */
  mode?: JoinablePoolMode
  /** on-demand only; absent fields take the recommended defaults. */
  onDemand?: OnDemandPoolSettings
  /** The manager pod's resources and the chart's NetworkPolicy (chart values, on-demand only). */
  managerCpu?: number
  managerMemoryMib?: number
  networkPolicy?: boolean
  /** The image its manager last reported running; a change there (a helm upgrade) updates `image`. */
  runningImage?: string
  /** on-demand: the size of each live or resumable pod (by name) its manager last reported. */
  podSizes?: Record<string, JoinablePoolSize>
  createdAt: string
}

export type JoinablePoolSize = { cpu: number; memoryMib: number; ephemeralMib: number }

export type JoinablePoolInput = Omit<JoinablePool, 'createdAt'>

/** Where joined workers dial: the coordinator's private address, never a public one. */
export type CoordinatorJoinEndpoint = {
  addresses: string[]
  port: number
  /** The coordinator's pairing public key; workers pin it from the link. */
  publicKeyB64: string
}

/** The worker image new pools start with; version is the Orca in it. setting: set on this coordinator;
 *  build: the one this Orca's release was built with. */
export type WorkerImage = {
  image: string
  version: string | null
  source: 'setting' | 'build'
}

/** The published Helm chart pools install from: an oci:// reference and its version. setting: set on
 *  this coordinator; build: the one this Orca's release published (its version is this Orca's). */
export type WorkerChart = { ref: string; version: string; source: 'setting' | 'build' }

/** The install command of a pool; it holds a fresh pool link, so it is copied and never shown. */
export type JoinablePoolInstallCommand = { command: string }

/** The pool's chart values (no secret: the link comes from a Secret you manage), for GitOps. */
export type JoinablePoolValues = { fileName: string; yaml: string }

/** Copy-paste details of a joinable pool (no secret in it). */
export type JoinablePoolDetails = {
  pool: JoinablePool
  coordinator: CoordinatorJoinEndpoint
  members: number
  /** on-demand pools: what their manager reported last; null before it joined. */
  manager?: PoolManagerStatus | null
  /** Chart values (by values.yaml key) that differ from what the manager runs: helm upgrade needed. */
  needsHelmUpgrade?: string[]
}

/** One archive: chart/, join-secret.yaml and README.md side by side; the link is only in the Secret. */
export type JoinablePoolBundle = { fileName: string; base64: string }

export const JOINED_WORKER_STATES = ['joined', 'retired'] as const
export type JoinedWorkerState = (typeof JOINED_WORKER_STATES)[number]

/** A machine that joined this coordinator; servers on one machine share its `machineKey`. */
export type JoinedWorker = {
  environmentId: string
  name: string
  installationId: string
  machineKey: string
  /** null for host-link joins. */
  pool: string | null
  linkId: string
  state: JoinedWorkerState
  /** The worker's tunnel is open now. */
  connected: boolean
  joinedAt: string
  retiredAt: string | null
}

export type WorkerJoinLinkCreateResult = {
  /** Shown once; the coordinator keeps only its hash. Never log it. */
  link: string
  summary: JoinLinkSummary
}

export type WorkerJoinLinkListResult = { links: JoinLinkSummary[] }
export type JoinedWorkerListResult = { workers: JoinedWorker[] }
/** workerImage: what a new pool's image is prefilled with (null: none known); coordinatorVersion: this
 *  Orca's version, to warn when the image carries another. */
export type JoinablePoolListResult = {
  pools: JoinablePoolDetails[]
  workerImage?: WorkerImage | null
  /** The chart the install command uses; null: none known (set one with worker-chart-set). */
  workerChart?: WorkerChart | null
  coordinatorVersion?: string
}
