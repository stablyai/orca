import type { WorkWeight } from './host-registry-contract'
import type { HostCapability } from './host-fleet-role-contract'

/** What a host reports about its capacity in each full status.get (claims for fit, never trust). */
export type HostResources = {
  /** The memory this process may use: the cgroup limit when one is set, else the machine's. */
  ramTotalMib: number
  /** Memory available now (cgroup-aware where the runtime can tell). */
  ramAvailableMib: number
  /** CPUs this process may use: a cgroup CPU limit (a pod's) when below the machine's. */
  cpuCount: number
  /** One-minute load average (the node's, inside a pod); null where the OS has none (Windows). */
  load1: number | null
  /** Free space on the volume the host keeps worktrees on; null when it could not tell. */
  diskFreeMib: number | null
  /** Size of that volume; absent from older hosts, null when it could not tell. */
  diskTotalMib?: number | null
  /** Whether a pnpm content store already exists there (a warm dependency cache). */
  pnpmStore: boolean
}

/** Named resource estimates for work; a task names one or sets its own numbers. */
export const WORK_PROFILES = ['light', 'agent', 'heavy', 'typecheck'] as const
export type WorkProfile = (typeof WORK_PROFILES)[number]

/** What one start is expected to use while it runs (like a Kubernetes request). */
export type WorkNeeds = {
  profile: WorkProfile | 'custom'
  ramMib: number
  diskMib: number
  cpu: number
  /** What the host must offer beyond room (e.g. computer use); absent: nothing. */
  capabilities?: HostCapability[]
}

const PROFILE_NEEDS: Readonly<Record<WorkProfile, Omit<WorkNeeds, 'profile'>>> = {
  // Reviews and small edits.
  light: { ramMib: 1024, diskMib: 512, cpu: 0.5 },
  // An agent with no build of its own.
  agent: { ramMib: 1536, diskMib: 1024, cpu: 1 },
  // Builds and test runs.
  heavy: { ramMib: 4096, diskMib: 4096, cpu: 2 },
  // A full TypeScript typecheck of a large repo.
  typecheck: { ramMib: 8192, diskMib: 4096, cpu: 2 }
}

export type WorkNeedsRequest = {
  weight: WorkWeight
  profile?: WorkProfile
  ramMib?: number
  diskMib?: number
  cpu?: number
  /** What this kind of work used here lately; replaces the profile's RAM, still counts as the profile. */
  observedRamMib?: number
  capabilities?: readonly HostCapability[]
}

/** The start's needs: its profile (light work defaults to light, heavy to heavy) with overrides. */
export function workNeeds(request: WorkNeedsRequest): WorkNeeds {
  const profile = request.profile ?? request.weight
  const base = PROFILE_NEEDS[profile]
  const custom =
    request.ramMib !== undefined || request.diskMib !== undefined || request.cpu !== undefined
  return {
    profile: custom ? 'custom' : profile,
    ramMib: request.ramMib ?? request.observedRamMib ?? base.ramMib,
    diskMib: request.diskMib ?? base.diskMib,
    cpu: request.cpu ?? base.cpu,
    ...(request.capabilities?.length ? { capabilities: [...request.capabilities] } : {})
  }
}

/** Needs assumed for running work placed before needs were recorded. */
export const UNRECORDED_WORK_NEEDS: WorkNeeds = { profile: 'agent', ...PROFILE_NEEDS.agent }

/** Owner-set per host; null keeps the default (no worker budget: only live free RAM limits). */
export type HostResourcePolicy = {
  ramReserveMib: number | null
  diskFloorMib: number | null
  /** At most this much RAM for workers there: a cap on the sum of their declared needs. */
  workerRamMib: number | null
  /** At most this many CPUs for workers there, by their declared needs. */
  workerCpu: number | null
}

export const DEFAULT_RESOURCE_POLICY: HostResourcePolicy = {
  ramReserveMib: null,
  diskFloorMib: null,
  workerRamMib: null,
  workerCpu: null
}

/** Memory kept free for the host itself: max(1.5 GiB, 10% of its RAM) unless the owner set one. */
export function hostRamReserveMib(ramTotalMib: number, policy: HostResourcePolicy): number {
  return policy.ramReserveMib ?? Math.max(1536, Math.round(ramTotalMib * 0.1))
}

/** Disk always left free on the worktree volume. */
export function hostDiskFloorMib(policy: HostResourcePolicy): number {
  return policy.diskFloorMib ?? 4096
}

/** Needs of this coordinator's work on a host, split by whether its last report already shows it. */
export type HostCommitments = {
  /** Every running or starting piece of work placed there, by its declared needs. */
  committedRamMib: number
  committedDiskMib: number
  committedCpu: number
  /** The part started after the host's last report (in flight, or too new to show in its free RAM). */
  unseenRamMib: number
  unseenDiskMib: number
  /** CPUs of that unseen part: the host's load average does not show it yet. */
  unseenCpu: number
}

export const NO_COMMITMENTS: HostCommitments = {
  committedRamMib: 0,
  committedDiskMib: 0,
  committedCpu: 0,
  unseenRamMib: 0,
  unseenDiskMib: 0,
  unseenCpu: 0
}

export function addNeeds(commitments: HostCommitments, needs: WorkNeeds): HostCommitments {
  return {
    committedRamMib: commitments.committedRamMib + needs.ramMib,
    committedDiskMib: commitments.committedDiskMib + needs.diskMib,
    committedCpu: commitments.committedCpu + needs.cpu,
    unseenRamMib: commitments.unseenRamMib + needs.ramMib,
    unseenDiskMib: commitments.unseenDiskMib + needs.diskMib,
    unseenCpu: commitments.unseenCpu + needs.cpu
  }
}

/** A host's room as host-list shows it: the owner's limits and what this coordinator's work holds. */
export type HostRoom = {
  ramReserveMib: number | null
  diskFloorMib: number
  /** Overrides the owner set; null fields use the defaults. */
  policy: HostResourcePolicy
  committedRamMib: number
  committedCpu: number
  /** Starts sent there that have not answered yet (counted, as they may be running). */
  unconfirmedStarts: number
  /** RAM a new start may still take; null when the host reports no resources. */
  ramLeftMib: number | null
  /** Why the next agent start would not go here now (it takes no new work; running work goes on). */
  full?: string | null
}

/** "6g", "6gi", "1536m", "512mi" or plain MiB ("2048") to MiB; null when unreadable. */
export function parseSizeMib(text: string): number | null {
  const match = /^(\d+(?:\.\d+)?)\s*([kmgt]?)i?b?$/i.exec(text.trim())
  if (!match) {
    return null
  }
  const scale: Record<string, number> = { k: 1 / 1024, '': 1, m: 1, g: 1024, t: 1024 * 1024 }
  const mib = Number(match[1]) * scale[match[2].toLowerCase()]
  return Number.isFinite(mib) ? Math.round(mib) : null
}

export function formatMib(mib: number): string {
  return mib >= 1024 ? `${(mib / 1024).toFixed(1)} GiB` : `${Math.round(mib)} MiB`
}
