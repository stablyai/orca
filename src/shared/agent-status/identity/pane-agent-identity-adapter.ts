import { collectAgentTitleEvidence, type AgentTitleEvidence } from '../title/agent-title-evidence'
import {
  PANE_AGENT_EVIDENCE_SOURCES,
  type PaneAgentEvidenceSource
} from './pane-agent-evidence-sources'
import type {
  PaneAgentEvidence,
  PaneAgentIdentity,
  PaneAgentIdentityInput,
  PaneAgentRunKey
} from './pane-agent-identity-resolver'

import type { TerminalAgent } from './terminal-agent'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'

/** All adapters delegate here so ranking, ambiguity and run eligibility cannot drift. */

/** Coverage requires authority-bearing evidence, independent of OS/remoteness; title alone never covers a pane. */
type PaneAgentCoverage = 'covered' | 'uncovered'

/** Host proof uses an opaque PID+start-time incarnation, never just a process name. Missing/ambiguous start identity
 * means uncovered; raw platform tuples stay off the renderer/remote wire. */
export type ForegroundProcessProof = {
  agent: TerminalAgent
  /** Opaque host-derived PID+start-time token. Compared for equality only, never decoded. */
  processIncarnation: string
  ptyIncarnationId?: string
  /** The execution authority that stamped the proof (see agent-status-observation.ts). */
  authorityId: string
  /** Age on the AUTHORITY's clock at capture. Replicas decay from this plus `validForMs`,
   *  never by subtracting a host wall clock from a local `Date.now()`. */
  capturedAgeMs: number
  validForMs: number
}

/** Only positive process replacement permits incarnation advance. Sends, turns, titles, transport loss and renderer-only
 * foreground changes do not prove replacement. Contract for the rebind gate; not yet consumed by sequencers. */
export type PaneReplacementProof =
  | { kind: 'accepted-launch'; launchToken: string; ptyIncarnationId: string }
  | { kind: 'process-replacement'; processIncarnation: string; authorityId: string }
  | { kind: 'provider-session-attach'; providerSessionId: string }

/** Future capability-negotiated host evidence, bounded and JSON-safe; old peers ignore it. Never infer it from bare agentIdentity. */
type PaneAgentIdentityEvidenceWire = {
  source: PaneAgentEvidenceSource
  coverage: PaneAgentCoverage
  authorityId?: string
  incarnation?: number
  freshness?: { capturedAgeMs: number; validForMs: number }
  /** Marks the scoped host-published title-only best-effort route (hand-started WSL panes).
   *  Counted separately, `unverifiable` for liveness, and never relabeled as covered proof. */
  titleOnlyActionFallback?: true
}

type CanonicalPaneAgentIdentityInput = {
  hookAgent?: TerminalAgent | null
  hookIsLive?: boolean
  hookRun?: PaneAgentRunKey
  /** Separate live/completed rows where available; hookAgent with hookIsLive:false retains single-slot compatibility. */
  completedHookAgent?: TerminalAgent | null
  completedHookRun?: PaneAgentRunKey
  launchAgent?: TuiAgent | null
  launchRun?: PaneAgentRunKey
  /** Foreground names alone are weak hints; only fresh processProof qualifies as covered process evidence. */
  foregroundAgent?: TerminalAgent | null
  processProof?: ForegroundProcessProof | null
  sleepingSessionAgent?: TerminalAgent | null
  sleepingRun?: PaneAgentRunKey
  /** Tab-level display fallback only; ignored unless `allowSibling` opts in. */
  siblingAgent?: TerminalAgent | null
  /** Additional tab-level sibling observations retained for ambiguity checking. */
  siblingAgents?: readonly TerminalAgent[]
  allowSibling?: boolean
  title?: string | null
  currentRun?: PaneAgentRunKey
  minimumSource?: PaneAgentEvidenceSource
  /** Preserve the existing ladder while uncovered during migration; absent fallback uses title-only evidence, never a host-specific ranking. */
  uncoveredFallback?: { agent: TerminalAgent | null; titleOnly?: boolean }
}

type CanonicalPaneAgentIdentity = {
  agent: TerminalAgent | null
  source: PaneAgentEvidenceSource | null
  coverage: PaneAgentCoverage
  /** True when the answer was derived from a parsed title (the uncovered/title-only marking). */
  titleOnly: boolean
  ambiguousAt?: PaneAgentEvidenceSource
  supersededSources: readonly PaneAgentEvidenceSource[]
}

/** Authority order, strongest first. This is the only place precedence is expressed. */
const SOURCE_RANK: readonly PaneAgentEvidenceSource[] = PANE_AGENT_EVIDENCE_SOURCES

/** Reject an unrecognised source instead of silently dropping it from the ranking loop. */
function sourceRankIndex(source: PaneAgentEvidenceSource): number {
  const index = SOURCE_RANK.indexOf(source)
  if (index === -1) {
    throw new Error(`Unknown pane-agent evidence source: ${String(source)}`)
  }
  return index
}

/** Run keys only supersede evidence from the same authority; unknown authorities stay eligible. */
function isPaneAgentRunEligible(
  run: PaneAgentRunKey | undefined,
  currentRun: PaneAgentRunKey | undefined
): boolean {
  return (
    run === undefined ||
    currentRun === undefined ||
    run.authorityId !== currentRun.authorityId ||
    run.incarnation === currentRun.incarnation
  )
}

/** Shared evidence ranking primitive used by every pane-identity adapter. */
export function resolveCanonicalPaneAgentEvidence<A extends string = TerminalAgent>(
  input: PaneAgentIdentityInput<A>
): PaneAgentIdentity<A> {
  const superseded: PaneAgentEvidenceSource[] = []
  const floor = input.minimumSource ? sourceRankIndex(input.minimumSource) : Number.MAX_SAFE_INTEGER
  const eligible = input.evidence.filter((item) => {
    if (item.source === 'sibling' && input.allowSibling !== true) {
      return false
    }
    if (sourceRankIndex(item.source) > floor) {
      return false
    }
    if (isPaneAgentRunEligible(item.run, input.currentRun)) {
      return true
    }
    superseded.push(item.source)
    return false
  })

  for (const source of SOURCE_RANK) {
    const matches = eligible.filter((item) => item.source === source)
    if (matches.length === 0) {
      continue
    }
    const agents = new Set(matches.map((item) => item.agent))
    if (agents.size > 1) {
      return { agent: null, source: null, ambiguousAt: source, supersededSources: superseded }
    }
    return { agent: matches[0].agent, source, supersededSources: superseded }
  }
  return { agent: null, source: null, supersededSources: superseded }
}

/** Freshness is judged on the authority's own clock: age at capture against its TTL. */
function isForegroundProcessProofFresh(proof: ForegroundProcessProof): boolean {
  return (
    Number.isFinite(proof.capturedAgeMs) &&
    Number.isFinite(proof.validForMs) &&
    proof.capturedAgeMs >= 0 &&
    proof.validForMs > 0 &&
    proof.capturedAgeMs <= proof.validForMs
  )
}

/** A proof only carries identity for the agent it names; a name mismatch is no proof at all. */
function processEvidenceFromProof(
  input: CanonicalPaneAgentIdentityInput
): PaneAgentEvidence<TerminalAgent> | null {
  const proof = input.processProof
  if (!proof || !isForegroundProcessProofFresh(proof)) {
    return null
  }
  if (input.foregroundAgent && input.foregroundAgent !== proof.agent) {
    return null
  }
  return { source: 'process', agent: proof.agent }
}

/** Evidence stronger than siblings and titles. Rows of a replaced run are included, so they can be reported. */
function authorityEvidence(
  input: CanonicalPaneAgentIdentityInput
): PaneAgentEvidence<TerminalAgent>[] {
  const evidence: PaneAgentEvidence<TerminalAgent>[] = []
  const add = (
    source: PaneAgentEvidenceSource,
    agent: TerminalAgent | null | undefined,
    run: PaneAgentRunKey | undefined
  ): void => {
    if (agent) {
      evidence.push({ source, agent, run })
    }
  }
  add(input.hookIsLive ? 'live-hook' : 'completed-hook', input.hookAgent, input.hookRun)
  add('completed-hook', input.completedHookAgent, input.completedHookRun)
  const processEvidence = processEvidenceFromProof(input)
  if (processEvidence) {
    evidence.push(processEvidence)
  }
  add('launch', input.launchAgent, input.launchRun)
  add('sleeping-session', input.sleepingSessionAgent, input.sleepingRun)
  return evidence
}

/** The caller's own answer, for a pane without authority evidence. */
function uncoveredFallbackIdentity(
  fallback: { agent: TerminalAgent | null; titleOnly?: boolean },
  title: AgentTitleEvidence | null
): CanonicalPaneAgentIdentity {
  const titleConflicts =
    title?.reason === 'conflicting-anchored-names' || title?.reason === 'conflicting-vendor-markers'
  const titleNamesSeveral = title?.reason === 'free-text-only' && title.freeTextNames.length > 1
  // A legacy title parser may have picked the first of several names; that must not pass as an answer.
  if (fallback.titleOnly === true && (titleConflicts || titleNamesSeveral)) {
    return {
      agent: null,
      source: null,
      coverage: 'uncovered',
      titleOnly: false,
      ...(titleConflicts ? { ambiguousAt: 'title' as const } : {}),
      supersededSources: []
    }
  }
  const { agent } = fallback
  const titleOnly = fallback.titleOnly ?? (agent !== null && agent === (title?.agent ?? null))
  return {
    agent,
    source: agent !== null && titleOnly ? 'title' : null,
    coverage: 'uncovered',
    titleOnly,
    supersededSources: []
  }
}

export function resolveCanonicalPaneAgentIdentity(
  input: CanonicalPaneAgentIdentityInput
): CanonicalPaneAgentIdentity {
  const authority = authorityEvidence(input)
  const title = input.title ? collectAgentTitleEvidence(input.title) : null
  if (authority.length === 0 && input.uncoveredFallback) {
    return uncoveredFallbackIdentity(input.uncoveredFallback, title)
  }

  const siblings = [
    ...(input.siblingAgent ? [input.siblingAgent] : []),
    ...(input.siblingAgents ?? [])
  ]
  const resolved = resolveCanonicalPaneAgentEvidence<TerminalAgent>({
    evidence: [
      ...authority,
      ...siblings.map((agent) => ({ source: 'sibling' as const, agent })),
      ...(title?.agent ? [{ source: 'title' as const, agent: title.agent }] : [])
    ],
    currentRun: input.currentRun,
    minimumSource: input.minimumSource,
    allowSibling: input.allowSibling
  })
  // Only this run's rows count, or a stale one makes a title-only answer look covered.
  const covered = authority.some(({ run }) => isPaneAgentRunEligible(run, input.currentRun))
  return {
    agent: resolved.agent,
    source: resolved.source,
    coverage: covered ? 'covered' : 'uncovered',
    titleOnly: resolved.source === 'title',
    ...(resolved.ambiguousAt ? { ambiguousAt: resolved.ambiguousAt } : {}),
    supersededSources: resolved.supersededSources
  }
}

/** Projects the host-local sidecar onto the optional wire shape. Returns undefined when there is
 *  nothing to publish — absence stays absence, and a bare `agentIdentity` with no sidecar is
 *  never treated as covered proof by any consumer. */
export function buildPaneAgentIdentityEvidenceWire(
  identity: CanonicalPaneAgentIdentity,
  run?: PaneAgentRunKey,
  freshness?: { capturedAgeMs: number; validForMs: number }
): PaneAgentIdentityEvidenceWire | undefined {
  if (identity.agent === null || identity.source === null) {
    return undefined
  }
  return {
    source: identity.source,
    coverage: identity.coverage,
    ...(run ? { authorityId: run.authorityId, incarnation: run.incarnation } : {}),
    ...(freshness ? { freshness } : {}),
    ...(identity.coverage === 'uncovered' && identity.titleOnly
      ? { titleOnlyActionFallback: true as const }
      : {})
  }
}
