import {
  isGitHubMergeabilityComputing,
  type GitHubPRMergeStateInput
} from './pull-request-merge-state'

export type GitHubPRMergeabilityFields = Pick<
  GitHubPRMergeStateInput,
  'mergeable' | 'mergeStateStatus'
>

/** The head and base a mergeability answer holds for; an unknown side never disagrees. */
export type GitHubPRMergeabilityIdentity = {
  headSha?: string | null
  baseSha?: string | null
  baseRefName?: string | null
}

export type GitHubPRMergeabilityRead = GitHubPRMergeabilityFields & GitHubPRMergeabilityIdentity

export type GitHubPRMergeabilitySurface = {
  /** Null when the host refused or could not read; that retries without spending an attempt. */
  read: () => Promise<GitHubPRMergeabilityRead | null>
  isVisible: () => boolean
  /** False while automatic PR reads are off on the host that reads this PR. */
  canRead?: () => boolean
}

/** GitHub starts computing on the first read, so the first re-read usually resolves; later ones back off. */
export const MERGEABILITY_RECHECK_DELAYS_MS = [2_500, 5_000, 10_000] as const
/**
 * Reads that came back with nothing (refused by the host's budget or failed) spend no attempt and
 * retry while a surface still shows the PR, backing off from the last step to this, about the
 * host's background budget window, so a busy budget delays the answer instead of ending it.
 */
export const MERGEABILITY_RECHECK_MISS_MAX_DELAY_MS = 5 * 60_000
/** PRs no surface shows any more keep their attempts and answer, newest first, up to this many. */
export const MERGEABILITY_RECHECK_IDLE_ENTRIES = 64
/** A kept answer older than this is read again when a surface next shows the PR still computing. */
export const MERGEABILITY_ANSWER_MAX_AGE_MS = 5 * 60_000

type Entry = {
  surfaces: Set<GitHubPRMergeabilitySurface>
  identity: GitHubPRMergeabilityIdentity
  attempts: number
  misses: number
  timer: ReturnType<typeof setTimeout> | null
  /** Bumped on every reset, so a read begun for an older head or base is dropped. */
  generation: number
  reading: boolean
  resolved: (GitHubPRMergeabilityRead & { at: number }) | null
}

function differs(a: string | null | undefined, b: string | null | undefined): boolean {
  return !!a && !!b && a !== b
}

export function sameMergeabilityIdentity(
  a: GitHubPRMergeabilityIdentity,
  b: GitHubPRMergeabilityIdentity
): boolean {
  return (
    !differs(a.headSha, b.headSha) &&
    !differs(a.baseSha, b.baseSha) &&
    !differs(a.baseRefName, b.baseRefName)
  )
}

function adopt(
  into: GitHubPRMergeabilityIdentity,
  from: GitHubPRMergeabilityIdentity
): GitHubPRMergeabilityIdentity {
  return {
    headSha: from.headSha || into.headSha,
    baseSha: from.baseSha || into.baseSha,
    baseRefName: from.baseRefName || into.baseRefName
  }
}

function entryKey(key: string, headSha: string | null | undefined): string {
  return `${key}\u0000${headSha ?? ''}`
}

function readable(surface: GitHubPRMergeabilitySurface): boolean {
  return surface.isVisible() && surface.canRead?.() !== false
}

/**
 * One bounded re-read per PR head and base that some visible surface shows as GitHub-computing,
 * shared by every surface. Each head has its own entry, and attempts and answers outlive the
 * surfaces (bounded LRU), so reopening a PR neither restarts the cap nor shows Checking again; a new
 * head, or a new base under the same head, starts over.
 */
export class GitHubPRMergeabilityRecheck {
  private readonly entries = new Map<string, Entry>()
  private readonly listeners = new Set<() => void>()

  /** Notifies when any PR's shared answer appears or goes away. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener()
    }
  }

  private reset(entry: Entry, identity: GitHubPRMergeabilityIdentity): void {
    if (entry.timer) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
    const hadAnswer = entry.resolved !== null
    entry.identity = identity
    entry.attempts = 0
    entry.misses = 0
    entry.generation += 1
    entry.reading = false
    entry.resolved = null
    if (hadAnswer) {
      this.notify()
    }
  }

  subscribe(
    prKey: string,
    surface: GitHubPRMergeabilitySurface,
    identity: GitHubPRMergeabilityIdentity = {}
  ): () => void {
    const key = entryKey(prKey, identity.headSha)
    let entry = this.entries.get(key)
    if (entry) {
      // Re-insert so the map's order is least recently used first.
      this.entries.delete(key)
      if (!sameMergeabilityIdentity(entry.identity, identity)) {
        this.reset(entry, identity)
      } else if (
        entry.resolved &&
        Date.now() - entry.resolved.at > MERGEABILITY_ANSWER_MAX_AGE_MS
      ) {
        this.reset(entry, adopt(entry.identity, identity))
      } else {
        entry.identity = adopt(entry.identity, identity)
      }
    } else {
      entry = {
        surfaces: new Set(),
        identity: adopt({}, identity),
        attempts: 0,
        misses: 0,
        timer: null,
        generation: 0,
        reading: false,
        resolved: null
      }
    }
    this.entries.set(key, entry)
    entry.surfaces.add(surface)
    this.arm(key, entry)
    return () => {
      const current = this.entries.get(key)
      if (!current?.surfaces.delete(surface) || current.surfaces.size > 0) {
        return
      }
      if (current.timer) {
        clearTimeout(current.timer)
        current.timer = null
      }
      this.pruneIdle()
    }
  }

  private pruneIdle(): void {
    let idle = 0
    for (const entry of this.entries.values()) {
      if (entry.surfaces.size === 0) {
        idle += 1
      }
    }
    for (const [key, entry] of this.entries) {
      if (idle <= MERGEABILITY_RECHECK_IDLE_ENTRIES) {
        return
      }
      if (entry.surfaces.size === 0) {
        this.entries.delete(key)
        idle -= 1
      }
    }
  }

  /** The shared answer for a PR at this head and base; stable between changes so render reads can compare it. */
  resolved(
    prKey: string,
    identity: GitHubPRMergeabilityIdentity = {}
  ): GitHubPRMergeabilityRead | null {
    const resolved = this.entries.get(entryKey(prKey, identity.headSha))?.resolved ?? null
    return resolved && sameMergeabilityIdentity(resolved, identity) ? resolved : null
  }

  /** Resumes entries that went idle while nothing showing them was visible or reads were off. */
  resume(): void {
    for (const [key, entry] of this.entries) {
      this.arm(key, entry)
    }
  }

  private arm(key: string, entry: Entry): void {
    if (
      entry.surfaces.size === 0 ||
      entry.timer ||
      entry.reading ||
      entry.resolved ||
      entry.attempts >= MERGEABILITY_RECHECK_DELAYS_MS.length ||
      !Array.from(entry.surfaces).some((surface) => surface.canRead?.() !== false)
    ) {
      return
    }
    const lastStep = MERGEABILITY_RECHECK_DELAYS_MS.at(-1) ?? 0
    const delay =
      entry.misses > 0
        ? Math.min(lastStep * 2 ** (entry.misses - 1), MERGEABILITY_RECHECK_MISS_MAX_DELAY_MS)
        : MERGEABILITY_RECHECK_DELAYS_MS[entry.attempts]
    entry.timer = setTimeout(() => {
      entry.timer = null
      void this.fire(key, entry)
    }, delay)
  }

  private async fire(key: string, entry: Entry): Promise<void> {
    const readers = Array.from(entry.surfaces).filter(readable)
    if (readers.length === 0) {
      return
    }
    const generation = entry.generation
    const current = () => this.entries.get(key) === entry && entry.generation === generation
    entry.reading = true
    let fields: GitHubPRMergeabilityRead | null = null
    // Surfaces may reach the PR through different routes; one that cannot read hands off to the next.
    for (const reader of readers) {
      fields = await reader.read().catch(() => null)
      if (fields || !current()) {
        break
      }
    }
    if (!current()) {
      return
    }
    entry.reading = false
    // A reply carrying neither field proves nothing about mergeability.
    const answered =
      fields && (fields.mergeable != null || fields.mergeStateStatus != null) ? fields : null
    if (!answered) {
      entry.misses += 1
      this.arm(key, entry)
      return
    }
    entry.attempts += 1
    // An answer for another head belongs to that head's surfaces, which read it themselves.
    if (
      !differs(answered.headSha, entry.identity.headSha) &&
      !isGitHubMergeabilityComputing({ state: 'open', ...answered })
    ) {
      // The answer holds for the head it reports and the base the surfaces showed when it was read.
      entry.identity = adopt(entry.identity, answered)
      entry.resolved = {
        mergeable: answered.mergeable,
        mergeStateStatus: answered.mergeStateStatus,
        ...entry.identity,
        at: Date.now()
      }
      this.notify()
      return
    }
    this.arm(key, entry)
  }
}

/** The PR with a settled answer applied, as every merge control and next step should read it. */
export function withGitHubPRMergeability<T extends GitHubPRMergeStateInput>(
  pr: T,
  answer: GitHubPRMergeabilityFields | null
): T {
  return answer
    ? {
        ...pr,
        mergeable: answer.mergeable ?? pr.mergeable,
        mergeStateStatus: answer.mergeStateStatus
      }
    : pr
}
