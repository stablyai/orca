import { AGENT_SESSION_TURN_RETRY_KINDS } from '../../agent-session/agent-session-turn-activity-wire'
import { readAgentSessionUsageLimit } from '../../agent-session/failures/agent-session-usage-limit'
// Normalize explicit hook/OSC status; a guarded interrupt fallback supplies done when the cancellation hook is missing.

import type { ProgramStatusFacet } from '../../program-status/facet'
import type { AgentProviderSessionMetadata } from '../../agent-session/lifecycle/agent-session-resume'
import type { AgentMainAgentStatus, AgentTurnFailure } from '../lifecycle/main-agent-status'
import { MAX_PROVIDER_DIAGNOSTIC_CHARS } from '../../agent-session/failures/agent-session-failure'
import type { AgentStateHistoryEntry } from '../lifecycle/agent-state-history'
import { isAgentTurnOutcome } from '../lifecycle/agent-turn-outcome'
import type { OrchestrationFleetAttention } from '../../orchestration/fleet/orchestration-fleet-attention'
import type { AgentStatusRowFacets } from './agent-status-observation'
import type { AgentChildWorkView } from '../child-work/agent-status-child-work-view'
import type { TerminalAgent } from '../identity/terminal-agent'
import {
  AGENT_MODEL_MAX_LENGTH,
  AGENT_STATUS_TOOL_INPUT_MAX_LENGTH,
  AGENT_TYPE_MAX_LENGTH,
  normalizeInteractivePromptField,
  normalizeOptionalField,
  normalizeOptionalMultilineField,
  normalizeStatusPromptField,
  normalizeTurnCompletedAtField,
  normalizeBackgroundCommandsField
} from './agent-status-field-normalization'
import { assertJsonTextStructureWithinLimits } from '../../json-stream/json-text-structure-limit'

import {
  normalizeAgentSubagentsField,
  type AgentSubagentSnapshot
} from './agent-status-subagent-snapshot'

export const AGENT_STATUS_STATES = ['working', 'blocked', 'waiting', 'done'] as const
export type AgentStatusState = (typeof AGENT_STATUS_STATES)[number]
export type AgentWorkingMode = 'monitoring'
export type AgentPassiveWaitReason = 'subagent' | 'ci' | 'timer' | 'background'

export function isAgentPassiveWaitReason(value: unknown): value is AgentPassiveWaitReason {
  return value === 'subagent' || value === 'ci' || value === 'timer' || value === 'background'
}

// Accept custom nonempty agent names; the well-known TerminalAgent/unknown union is only a pattern-matching convenience.
export type WellKnownAgentType = TerminalAgent | 'unknown'
export type AgentType = WellKnownAgentType | (string & {})

export type AgentStatusOrchestrationContext = {
  taskId: string
  dispatchId: string
  /** Runtime-authoritative lifecycle state. Hook-only contexts may omit it. */
  dispatchStatus?: 'pending' | 'dispatched' | 'completed' | 'failed' | 'circuit_broken'
  taskTitle?: string
  displayName?: string
  parentTerminalHandle?: string
  parentPaneKey?: string
  /** Sidebar nesting only. A past assignment does not route notifications to a coordinator. */
  restoredParentPaneKey?: string
  coordinatorHandle?: string
  orchestrationRunId?: string
  /** Durable orchestration categories combined with the current push-fed status observation. */
  attention?: OrchestrationFleetAttention
}

/** A past assignment kept only to nest its row; the chat no longer reports to a coordinator. */
export function isRestoredLineage(
  orchestration: Pick<AgentStatusOrchestrationContext, 'restoredParentPaneKey'>
): boolean {
  return orchestration.restoredParentPaneKey !== undefined
}

/** True while a worker's Dispatch has not been runtime-confirmed settled (omitted status fails closed). */
export function hasUnsettledOrchestrationDispatch(
  orchestration: Pick<AgentStatusOrchestrationContext, 'dispatchStatus'> | null | undefined
): boolean {
  return orchestration
    ? !['completed', 'failed', 'circuit_broken'].includes(orchestration.dispatchStatus ?? '')
    : false
}

export type AgentStatusEntry = {
  paneSleep?: { ptyId: string; incarnationId?: string }
  /** Renderer-local status-feed confirmation for children; absent on hook rows. */
  subagentObservation?: 'live' | 'unverifiable'
  state: AgentStatusState
  /** Ongoing work that does not require foreground agent execution. Only valid while working. */
  workingMode?: AgentWorkingMode
  /** Confirmed work holding a finished lead turn open. */
  passiveWaitReason?: AgentPassiveWaitReason
  /** Working only for a conversation command (e.g. /compact), never a user request turn. */
  commandOnly?: true
  /** Cache the latest prompt across tool events until a new prompt/reset; empty means unknown. */
  prompt: string
  /** Timestamp (ms) of the last status update. */
  updatedAt: number
  /** Original evidence clock; delivery updatedAt restamps reconnect replays. Local/older-host rows omit this and use updatedAt for freshness. */
  evidenceObservedAt?: number
  /** True only while a host-held structured session is represented by its live status feed. */
  structuredHostOwned?: true
  /** State entry time stays fixed while tool/prompt pings advance updatedAt. */
  stateStartedAt: number
  /** See AgentStatusPayload. */
  attentionTurnAt?: number
  /** `updatedAt` of the write that switched into `state`; see AgentStateHistoryEntry.observedAt. */
  stateObservedAt?: number
  /** Host-stamped lead turn opening; older hosts/writers without turn clocks fall back to stateStartedAt. */
  turnStartedAt?: number
  /** When a person last sent a message, which may join a running turn. Zero means no personal sends. */
  personSentAt?: number
  /** Paired clients receive only the digest of an unstamped interaction key. */
  promptInteractionDigest?: string
  /** A tool update can omit the working turn's prompt without starting another turn. */
  workingPromptDigest?: string
  /** The host can see a submission while the client still owns the displayed terminal state. */
  mirroredSubmission?: {
    sentAt?: number
    promptId?: string
    promptAt?: number
    promptInteractionId?: string
  }
  /** Outstanding structured chat questions and approvals, including async questions. */
  pendingPromptIds?: readonly string[]
  /** The interrupted turn's key or the host's fault timestamp, even while a question is pending. */
  turnFaultId?: string | number
  /** The host's turn-end stamp; see `AgentStatusIpcPayload.turnEndedAt`. */
  turnEndedAt?: number
  /** How the host identified that end; see `TurnEndDisposition`. */
  turnEndDisposition?: TurnEndDisposition
  /** Whose agent this row belongs to (name, icon, account, launch, resume); behavior rules read statusHarnessOf(row). */
  agentType?: AgentType
  /** Underlying harness dialect when a custom CLI agent uses a built-in hook preset; omitted for built-ins and HTTP-status webhooks. */
  harness?: AgentStatusHarness
  /** Provider model currently used by this session. */
  model?: string
  /** Command installed by the running OMP extension; absent on older hosts. */
  modelSwitchCommand?: 'orca-model'
  /** Composite key: `${tabId}:${leafId}` where leafId is a stable UUID layout leaf. */
  paneKey: string
  /** Runtime terminal handle for matching retained parent rows when the parent
   *  pane key cannot be re-derived after terminal teardown. */
  terminalHandle?: string
  /** Retain host workspace attribution for orchestration workers reporting before their renderer tab exists. */
  worktreeId?: string
  /** Accepted transport authority for this live row; null means local. */
  connectionId?: string | null
  /** Tab attribution from the hook IPC payload, when available. */
  tabId?: string
  terminalTitle?: string
  /** Rolling log of previous states, capped at AGENT_STATE_HISTORY_MAX. */
  stateHistory: AgentStateHistoryEntry[]
  /** Observed session origin for row ordering; recent history can evict its first state. */
  firstStateStartedAt?: number
  /** Name of the tool the agent is currently using (e.g. "Edit", "Bash"). */
  toolName?: string
  /** Short preview of the tool input (e.g. file path, command). */
  toolInput?: string
  /** Keep full AskUserQuestion JSON for cards, not toolInput previews; clear when the agent moves on. */
  interactivePrompt?: string
  interactivePromptObservation?: AgentStatusRowFacets['observation']
  /** Most recent assistant message preview, when the hook carried one. */
  lastAssistantMessage?: string
  /** Dashboard may show tool output, but native-chat streaming must not present tool stdout as assistant prose. */
  lastAssistantMessageIsToolOutput?: boolean
  /** Retain the last completed non-boundary output across working: batched done→working publication may already clear lastAssistantMessage. */
  lastCompletedAssistantMessage?: string
  /** True when this `done` was reached via interrupt, not normal completion
   *  (agent-reported or Orca's guarded fallback). Undefined otherwise. */
  interrupted?: boolean
  /** True when this `done` is a session boundary, not a completed turn. See AgentStatusPayload. */
  sessionBoundary?: boolean
  /** See AgentStatusPayload. */
  hasEarlierTurns?: true
  /** See AgentStatusPayload. */
  permissionSettled?: true
  /** Dispatch hierarchy belongs to panes, not worktrees: workers can share the coordinator's worktree. */
  orchestration?: AgentStatusOrchestrationContext
  /** Live in-process subagents/teammates of this pane's session. Absent when
   *  none are tracked; the sidebar derives indented child rows from it. */
  subagents?: AgentSubagentSnapshot[]
  /** The main agent's own state; absent from old hosts and from writers that carry no main agent fact
   *  (OSC, launch seeds), where readers fall back to `state`. */
  mainAgent?: AgentMainAgentStatus
  /** The host's child-work views for this session, when it publishes them; child rows then read
   *  these instead of `subagents`. Absent from older hosts. */
  children?: AgentChildWorkView[]
  /** Provider-owned conversation/session id captured from hook payloads.
   *  Used only for exact CLI resume; Orca terminal ids are not agent-session ids. */
  providerSession?: AgentProviderSessionMetadata
  /** The execution host's Orca id for this terminal agent's conversation; null while that host
   *  has not named it yet; absent from older hosts. */
  orcaSessionId?: string | null
  /** The launch owner's last word: its admitted launch runs (true) or none (false); absent from older hosts. */
  launchAttested?: boolean
  /** Host-only: the host saw its user end this pane's agent, so the conversation is not resumed.
   *  Clients drop their saved record of it. Older hosts omit it. */
  resumeRetired?: true
  /** False when the status belongs to a non-terminal owner that restores itself. */
  terminalResumeEligible?: false
  /** A tmux or shared server, not this pane, runs this conversation: never the pane's resume. */
  executionHost?: 'shared'
  /** Live-only Command Code turn boundary key; not persisted to last-status.json. */
  promptInteractionKey?: string
  /** Live OSC 7501 facet never decides state; read through resolveProgramStatusPresentation beside the state owner. */
  programStatus?: ProgramStatusFacet
  /** Hydrated nonterminal rows are immediately stale; accepted live events clear this flag.
   * Hosts also use it for pre-process evidence: preserve identity without claiming current status. */
  restoredUnconfirmed?: boolean
} & AgentStatusRowFacets

// ─── Agent status payload shape (what hook receivers send via IPC) ──────────
// Hook integrations provide only normalized state fields; the renderer fills the rest (updatedAt, paneKey, …) on IPC receipt.

export type AgentStatusHarness = 'claude'

/** Returns the harness dialect for runtime behavior rules, falling back to `agentType` for built-in agents. */
export function statusHarnessOf(
  row: { agentType?: AgentType; harness?: AgentStatusHarness } | null | undefined
): AgentType | undefined {
  return row?.harness ?? row?.agentType
}

export type AgentStatusPayload = {
  state: AgentStatusState
  /** Ongoing work that does not require foreground agent execution. Only valid while working. */
  workingMode?: AgentWorkingMode
  passiveWaitReason?: AgentPassiveWaitReason
  /** Working only for a conversation command (e.g. /compact), never a user request turn. Set only from a chat's session summary. */
  commandOnly?: true
  prompt?: string
  /** Whose agent this row belongs to (name, icon, account, launch, resume); behavior rules read statusHarnessOf(row). */
  agentType?: AgentType
  harness?: AgentStatusHarness
  model?: string
  modelSwitchCommand?: 'orca-model'
  toolName?: string
  toolInput?: string
  /** JSON string of the AskUserQuestion tool input, captured live. See the
   *  AgentStatusEntry field for semantics. Not truncated like toolInput. */
  interactivePrompt?: string
  lastAssistantMessage?: string
  /** See the AgentStatusEntry field for semantics. */
  lastAssistantMessageIsToolOutput?: boolean
  interrupted?: boolean
  /** done session boundaries (connect/resume/clear) are not turn completions; notifications/automations/badges/end clocks must ignore them (STA-3386). */
  sessionBoundary?: boolean
  /** This boundary reopened or compacted a conversation. Absent for a new one, older hosts, and agents that do not say. */
  hasEarlierTurns?: true
  /** Wall-clock ms when the lead turn ended while Claude background inventory kept the pane `working`.
   *  `stateStartedAt` stays pinned for that whole working run, so this is the per-turn identity.
   *  Present on the gated `working` row and that turn's later all-clear `done`. Event-only — not stored on AgentStatusEntry. */
  turnCompletedAt?: number
  /** On a `done` where only a bot's quiet turns followed the shown reply, or a mail notice's turn failed in an
   *  outage already told: the turn end it belongs to, which unread is judged by through
   *  `agentAttentionTurnAt`. Absent otherwise, and from older hosts. */
  attentionTurnAt?: number
  /** Live in-process children of the reporting session. See AgentStatusEntry. */
  subagents?: AgentSubagentSnapshot[]
  /** While the lead's turn is over and only its background shells keep the row `working`: what they run. */
  backgroundCommands?: string[]
  /** The entire live inventory consists of commands or monitors, with no session cron. */
  claudeCommandsOnly?: true
  /** The main agent's own state and last-turn verdict. See AgentMainAgentStatus. Producers publish it
   *  beside the combined `state`; a reader that predates it keeps reading `state`. */
  mainAgent?: AgentMainAgentStatus
  /** The execution host awaits a launched Claude task’s wake-up or its finishing turn. */
  claudeTaskWakeupPending?: 'notification' | 'finishing-turn'
  /** Whether the agent's input box holds unsent text, as the agent itself reports it (Pi); absent when
   *  unreported. Host-local: mail delivery reads it; it is not published to paired clients. */
  composerDraft?: boolean
  /** The permission request this `working` run followed ended itself. Absent when another agent's
   *  event moved the row while the request may still wait, and from older hosts. A relay sets it on every
   *  `working` row with no request open; the receiving host keeps it only after a wait. */
  permissionSettled?: true
}

/** Parsing always supplies prompt (empty if omitted); optional tool/assistant fields distinguish no update from explicit clearing. */
export type ParsedAgentStatusPayload = Omit<AgentStatusPayload, 'prompt'> & { prompt: string }

/** Explicitly select status fields from flattened IPC; spreading would leak launchToken, connectionId, promptInteractionKey and providerSessionOnly to paired clients. */
export function pickParsedAgentStatusPayload(
  row: ParsedAgentStatusPayload
): ParsedAgentStatusPayload {
  return {
    state: row.state,
    ...(row.workingMode !== undefined ? { workingMode: row.workingMode } : {}),
    ...(row.passiveWaitReason !== undefined ? { passiveWaitReason: row.passiveWaitReason } : {}),
    prompt: row.prompt,
    ...(row.agentType !== undefined ? { agentType: row.agentType } : {}),
    ...(row.harness !== undefined ? { harness: row.harness } : {}),
    ...(row.model !== undefined ? { model: row.model } : {}),
    ...(row.modelSwitchCommand ? { modelSwitchCommand: row.modelSwitchCommand } : {}),
    ...(row.toolName !== undefined ? { toolName: row.toolName } : {}),
    ...(row.toolInput !== undefined ? { toolInput: row.toolInput } : {}),
    ...(row.interactivePrompt !== undefined ? { interactivePrompt: row.interactivePrompt } : {}),
    ...(row.lastAssistantMessage !== undefined
      ? { lastAssistantMessage: row.lastAssistantMessage }
      : {}),
    ...(row.lastAssistantMessageIsToolOutput !== undefined
      ? { lastAssistantMessageIsToolOutput: row.lastAssistantMessageIsToolOutput }
      : {}),
    ...(row.interrupted !== undefined ? { interrupted: row.interrupted } : {}),
    ...(row.sessionBoundary !== undefined ? { sessionBoundary: row.sessionBoundary } : {}),
    ...(row.hasEarlierTurns ? { hasEarlierTurns: row.hasEarlierTurns } : {}),
    ...(row.turnCompletedAt !== undefined ? { turnCompletedAt: row.turnCompletedAt } : {}),
    ...(row.attentionTurnAt !== undefined ? { attentionTurnAt: row.attentionTurnAt } : {}),
    ...(row.subagents !== undefined ? { subagents: row.subagents } : {}),
    ...(row.claudeCommandsOnly && { claudeCommandsOnly: true as const }),
    ...(row.backgroundCommands !== undefined ? { backgroundCommands: row.backgroundCommands } : {}),
    ...(row.mainAgent !== undefined ? { mainAgent: row.mainAgent } : {}),
    ...(row.claudeTaskWakeupPending !== undefined
      ? { claudeTaskWakeupPending: row.claudeTaskWakeupPending }
      : {}),
    ...(row.permissionSettled ? { permissionSettled: row.permissionSettled } : {})
  }
}

/** Hook set/snapshot IPC shares one shape so renderers use one setAgentStatus path. */
/** Maximum character length for the toolName field. */
export const AGENT_STATUS_TOOL_NAME_MAX_LENGTH = 60
/** 8KB preserves paragraph summaries while bounding per-pane cache growth. */
export const AGENT_STATUS_ASSISTANT_MESSAGE_MAX_LENGTH = 8000
/** Keep full question JSON/options, with a cap to bound cache; preview cuts would corrupt it. */
export const AGENT_STATUS_INTERACTIVE_PROMPT_MAX_LENGTH = 16000
// Re-exported here because every consumer reaches for the entry type and its freshness gate
// together; the clock rules themselves live in agent-status-freshness.ts.

// Why: ReadonlySet<string> so .has() accepts any string without a cast here; the narrowing cast stays on the return line where it's proven safe.
const VALID_STATES: ReadonlySet<string> = new Set<string>(AGENT_STATUS_STATES)

/** identified proves a new/continued/repeated turn; ambiguous cannot distinguish repeats from missed openings. Absence is legacy (older hosts, replays, unclassified agents). */
export type TurnEndDisposition = 'identified' | 'ambiguous'

export type HostTurnEndFacts = { turnEndedAt?: number; turnEndDisposition?: TurnEndDisposition }

export function isTurnEndDisposition(value: unknown): value is TurnEndDisposition {
  return value === 'identified' || value === 'ambiguous'
}

/** The host's turn-end facts of a row, for the copies that carry them. */
export function pickHostTurnEnd(row: HostTurnEndFacts): HostTurnEndFacts {
  return {
    ...(row.turnEndedAt !== undefined ? { turnEndedAt: row.turnEndedAt } : {}),
    ...(row.turnEndDisposition !== undefined ? { turnEndDisposition: row.turnEndDisposition } : {})
  }
}

export function isAgentStatusState(value: unknown): value is AgentStatusState {
  return typeof value === 'string' && VALID_STATES.has(value)
}

export const AGENT_STATUS_JSON_STRUCTURE_LIMITS = {
  structuralTokens: 4096,
  nestingDepth: 16
} as const

/** A failed turn's error code (`rate_limit`) and its bounded message; anything else is dropped. */
function normalizeAgentTurnFailure(value: unknown): AgentTurnFailure | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  const { error, message, resetsAt, usageLimit } = value as Record<string, unknown>
  if (typeof error !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(error)) {
    return undefined
  }
  const text = normalizeOptionalMultilineField(message, MAX_PROVIDER_DIAGNOSTIC_CHARS)
  const reset =
    typeof resetsAt === 'number' && Number.isFinite(resetsAt) && resetsAt > 0 ? resetsAt : undefined
  const limit = readAgentSessionUsageLimit(usageLimit)
  return {
    error,
    ...(limit ? { usageLimit: limit } : {}),
    ...(text ? { message: text } : {}),
    ...(reset !== undefined ? { resetsAt: reset } : {})
  }
}

/** Drop malformed mainAgent alone; combined state remains valid, matching the older-host fallback. */
export function normalizeMainAgentStatusField(value: unknown): AgentMainAgentStatus | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  const obj = value as Record<string, unknown>
  const state = obj.state
  if (!isAgentStatusState(state)) {
    return undefined
  }
  if (typeof obj.stateStartedAt !== 'number' || !Number.isFinite(obj.stateStartedAt)) {
    return undefined
  }
  const failure =
    state === 'done' && obj.outcome === 'failure'
      ? normalizeAgentTurnFailure(obj.failure)
      : undefined
  const retrying = AGENT_SESSION_TURN_RETRY_KINDS.find((kind) => kind === obj.retrying)
  return {
    state,
    // Why: a verdict belongs to a finished turn; anything riding on a live state is stale.
    ...(state === 'done' && isAgentTurnOutcome(obj.outcome) ? { outcome: obj.outcome } : {}),
    ...(failure ? { failure } : {}),
    ...(state === 'working' && obj.stopping === true ? { stopping: true as const } : {}),
    ...(state === 'working' && retrying ? { retrying } : {}),
    ...(state === 'done' && obj.shellEndWatched === true ? { shellEndWatched: true as const } : {}),
    stateStartedAt: obj.stateStartedAt
  }
}

/** Apply identical validation to JSON/object entrypoints; return null for malformed payloads or invalid states. */
function normalizeAgentStatusObject(parsed: unknown): ParsedAgentStatusPayload | null {
  if (typeof parsed !== 'object' || parsed === null) {
    return null
  }
  const obj = parsed as Record<string, unknown>
  // Why: explicit typeof guard rejects non-string values instead of leaning on Set.has to return false for mismatched types.
  if (typeof obj.state !== 'string') {
    return null
  }
  const state = obj.state
  if (!VALID_STATES.has(state)) {
    return null
  }
  const mainAgent = normalizeMainAgentStatusField(obj.mainAgent)
  const harness: AgentStatusHarness | undefined = obj.harness === 'claude' ? 'claude' : undefined
  return {
    state: state as AgentStatusState,
    workingMode: state === 'working' && obj.workingMode === 'monitoring' ? 'monitoring' : undefined,
    passiveWaitReason:
      state === 'working' &&
      mainAgent?.state === 'done' &&
      isAgentPassiveWaitReason(obj.passiveWaitReason)
        ? obj.passiveWaitReason
        : undefined,
    prompt: normalizeStatusPromptField(obj.prompt),
    // Why: normalize like the other single-line fields so embedded newlines (e.g. `agentType: "claude\nrogue"`) can't break single-line UI and equality checks.
    agentType: normalizeOptionalField(obj.agentType, AGENT_TYPE_MAX_LENGTH),
    ...(harness ? { harness } : {}),
    model: normalizeOptionalField(obj.model, AGENT_MODEL_MAX_LENGTH),
    ...(obj.modelSwitchCommand === 'orca-model'
      ? { modelSwitchCommand: 'orca-model' as const }
      : {}),
    toolName: normalizeOptionalField(obj.toolName, AGENT_STATUS_TOOL_NAME_MAX_LENGTH),
    toolInput: normalizeOptionalField(obj.toolInput, AGENT_STATUS_TOOL_INPUT_MAX_LENGTH),
    interactivePrompt: normalizeInteractivePromptField(
      obj.interactivePrompt,
      AGENT_STATUS_INTERACTIVE_PROMPT_MAX_LENGTH
    ),
    lastAssistantMessage: normalizeOptionalMultilineField(
      obj.lastAssistantMessage,
      AGENT_STATUS_ASSISTANT_MESSAGE_MAX_LENGTH
    ),
    // Only explicit true means known tool output; absent/false retain older-host behavior without suppressing prose.
    lastAssistantMessageIsToolOutput:
      obj.lastAssistantMessageIsToolOutput === true ? true : undefined,
    // Why: only meaningful on `done`; coerce to undefined elsewhere so it can't leak stale truth across transitions.
    interrupted: obj.interrupted === true && state === 'done' ? true : undefined,
    sessionBoundary: obj.sessionBoundary === true && state === 'done' ? true : undefined,
    ...(obj.hasEarlierTurns === true && obj.sessionBoundary === true && state === 'done'
      ? { hasEarlierTurns: true as const }
      : {}),
    turnCompletedAt: normalizeTurnCompletedAtField(obj.turnCompletedAt, state),
    ...(state === 'done' &&
    typeof obj.attentionTurnAt === 'number' &&
    Number.isFinite(obj.attentionTurnAt) &&
    obj.attentionTurnAt > 0
      ? { attentionTurnAt: obj.attentionTurnAt }
      : {}),
    subagents: normalizeAgentSubagentsField(obj.subagents),
    ...(obj.claudeCommandsOnly === true &&
      obj.agentType === 'claude' &&
      state === 'working' && { claudeCommandsOnly: true as const }),
    backgroundCommands: normalizeBackgroundCommandsField(obj.backgroundCommands, state),
    mainAgent,
    ...(obj.agentType === 'claude' &&
    state !== 'done' &&
    (obj.claudeTaskWakeupPending === 'notification' ||
      obj.claudeTaskWakeupPending === 'finishing-turn')
      ? { claudeTaskWakeupPending: obj.claudeTaskWakeupPending }
      : {}),
    ...(typeof obj.composerDraft === 'boolean' ? { composerDraft: obj.composerDraft } : {}),
    ...(obj.permissionSettled === true && state === 'working'
      ? { permissionSettled: true as const }
      : {})
  }
}

/** Normalize deserialized IPC directly to avoid JSON round trips on frequent tool events. */
export function normalizeAgentStatusPayload(payload: unknown): ParsedAgentStatusPayload | null {
  return normalizeAgentStatusObject(payload)
}

/** Reject malformed hook/OSC 9999 JSON or invalid states as null. */
export function parseAgentStatusPayload(json: string): ParsedAgentStatusPayload | null {
  try {
    assertJsonTextStructureWithinLimits(json, AGENT_STATUS_JSON_STRUCTURE_LIMITS)
    return normalizeAgentStatusObject(JSON.parse(json))
  } catch {
    return null
  }
}
