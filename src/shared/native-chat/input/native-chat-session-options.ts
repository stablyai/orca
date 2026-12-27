import { createNonSecureContextUuid } from '../../identifiers/non-secure-context-uuid'
import type { AgentType } from '../../agent-status/contracts/agent-status-types'
import type {
  AgentCliChannelLag,
  AgentCliManualUpdate,
  AgentCliModelRequirement,
  AgentCliUpdateAgent
} from '../../agent-launch/installation/agent-cli-update'

export type SessionOptionValue = string | boolean

export type SessionOptionSelectChoice = {
  value: string
  label: string
  /** Text for a compact segment; `label` stays its accessible name. */
  shortLabel?: string
  description?: string
  /** Folded under More models; a matching search still lists it. */
  legacy?: true
  /** Listed only by a matching search; never set on the current choice. */
  hidden?: true
}

/** default describes catalog display, never running-agent evidence. dispatched is sent but unread and may be corrected by reports.
 * Both transports emit dispatched; inspect descriptor.transport to distinguish lanes. */
export type SessionOptionValueSource = 'applied' | 'dispatched' | 'reported' | 'default' | 'unknown'

/** catalog types PTY commands and confirms by reading the screen; agent-session uses structured per-turn reports. */
export type NativeChatLiveOptionTransport = 'catalog' | 'agent-session'

/** Closed localized reason keys: exhaustive handling catches drift without leaking untranslated English. */
export type SessionOptionDisabledReason =
  | 'available-after-session-start'
  | 'set-when-session-starts'
  | 'models-loading'
  | 'sign-in-for-models'

export type SessionOptionDescriptor = {
  id: string
  label: string
  description?: string
  category?: 'model' | 'thought_level' | 'model_config' | 'mode'
  kind:
    | {
        type: 'select'
        currentValue?: string
        choices: SessionOptionSelectChoice[]
        /** Presentation when no value is known; never an input selection. */
        placeholder?: string
        /** What the running agent reports when currentValue delegates to it; presentation only. */
        reportedValue?: string
        /** The agent whose own settings an Own permission choice follows; presentation only. */
        settingsAgent?: string
      }
    /** Switches require values or unset renders false against the catalog default; confirmation remains valueSource’s responsibility. */
    | {
        type: 'boolean'
        currentValue: boolean
      }
  valueSource: SessionOptionValueSource
  /** Explicit lane is required: dispatched cannot distinguish PTY from structured transports. */
  transport: NativeChatLiveOptionTransport
  settable: boolean
  disabledReason?: SessionOptionDisabledReason
  /** Active value when a saved selection intentionally waits for a later input. */
  activeValue?: string
  /** Model-pill display only: a provider fallback runs in place of currentValue, which stays the selection. */
  fallbackModel?: string
  /** Picker-only/flip-only PTY commands need action rows rather than invented absolute control states. */
  action?: { type: 'agent-picker' | 'toggle-command' }
}

/** Sent-but-unread PTY value. Both lanes emit dispatched, so transport must restrict the caption to terminal screen-read confirmation. */
export function sessionOptionDispatchUnconfirmed(
  descriptor: Pick<SessionOptionDescriptor, 'valueSource' | 'transport'>
): boolean {
  return descriptor.valueSource === 'dispatched' && descriptor.transport === 'catalog'
}

/** Switches always display values: distinguish launch-sent catalog defaults from unreported running state, which may differ. */
export type SessionOptionValueMarker = 'default' | 'unreported'

/** Display-only: it labels a rendered value and never gates what is sent, which
 *  stays sourced from tracked picks. */
export function sessionOptionValueMarker(
  descriptor: Pick<SessionOptionDescriptor, 'valueSource'>
): SessionOptionValueMarker | null {
  if (descriptor.valueSource === 'default') {
    return 'default'
  }
  return descriptor.valueSource === 'unknown' ? 'unreported' : null
}

/** Like Fast off, the standard tier adds nothing to a summary pill. */
export function isDefaultServiceTier(
  descriptor: Pick<SessionOptionDescriptor, 'id' | 'kind'>
): boolean {
  return (
    descriptor.id === 'serviceTier' &&
    descriptor.kind.type === 'select' &&
    descriptor.kind.currentValue === 'default'
  )
}

export type SessionOptionSetResult = {
  snapshot: SessionOptionDescriptor[]
}

type SavedSessionOptions = {
  model?: string
  valuesByModel?: Record<string, Record<string, SessionOptionValue>>
}

// Keep interactive picks separate from dormant model and effort records left by older releases.
export type PersistedNativeChatSessionOptions = Partial<
  Record<
    string,
    SavedSessionOptions & {
      interactive?: SavedSessionOptions & { serviceTier?: string; fastMode?: boolean }
      interactiveByAccount?: Record<string, SavedSessionOptions>
    }
  >
>

/** Agents whose new interactive chats start on the last model and effort picked in a chat. */
export const INTERACTIVE_PICK_AGENTS = ['codex', 'claude'] as const

export function remembersInteractiveChatPicks(
  agent: AgentType
): agent is (typeof INTERACTIVE_PICK_AGENTS)[number] {
  return INTERACTIVE_PICK_AGENTS.some((candidate) => candidate === agent)
}

// Older desktop clients also submit Standard when the user changes only the model.
export const AGENT_SESSION_EXPLICIT_CODEX_SPEED_CAPABILITY = 'agent-session.explicit-codex-speed.v1'

export const AGENT_SESSION_ORDERED_CODEX_SPEED_CAPABILITY = 'agent-session.explicit-codex-speed.v2'

type SpeedOrder = { writer: string; sequence: number }
export type CodexSpeedEdit = {
  implicitSpeed?: boolean
  fastServiceTier?: string
  speedOrder?: SpeedOrder
}

let writer: string | undefined
let sequence = 0

// A reply in another chat can overtake a pick. Compare only edits issued by this client instance.
export function nextCodexSpeedOrder(): SpeedOrder {
  writer ??= createNonSecureContextUuid()
  return { writer, sequence: ++sequence }
}

export type NativeChatSessionOptionSettingsMutation =
  | {
      type: 'apply-picks'
      explicitSpeed?: true
      speedOrder?: SpeedOrder
      fastServiceTier?: string
      agent: AgentType
      picks: readonly {
        modelId: string
        optionId: string
        value: SessionOptionValue
        adoptModelAsLaunchDefault?: boolean
      }[]
      /** The chat the picks were made in; picks in a bot's conversation are kept on that bot. */
      sessionId?: string
    }
  | { type: 'clear-model-if-missing'; agent: AgentType; availableModelIds: readonly string[] }

export function codexSpeedPick(
  mutation: Extract<NativeChatSessionOptionSettingsMutation, { type: 'apply-picks' }>
) {
  return (
    mutation.agent === 'codex' &&
    mutation.picks.findLast(({ optionId }) => optionId === 'serviceTier' || optionId === 'fastMode')
  )
}

export function explicitCodexSpeedMutation(
  mutation: Extract<NativeChatSessionOptionSettingsMutation, { type: 'apply-picks' }>,
  speed: CodexSpeedEdit | undefined,
  capabilities: 'local' | readonly string[] | null | undefined
): NativeChatSessionOptionSettingsMutation {
  if (
    capabilities !== 'local' &&
    !capabilities?.includes(AGENT_SESSION_EXPLICIT_CODEX_SPEED_CAPABILITY)
  ) {
    return mutation
  }
  const ordered =
    capabilities === 'local' || capabilities.includes(AGENT_SESSION_ORDERED_CODEX_SPEED_CAPABILITY)
  return {
    ...mutation,
    explicitSpeed: true,
    ...(speed?.fastServiceTier && { fastServiceTier: speed.fastServiceTier }),
    ...(ordered && speed?.speedOrder && { speedOrder: speed.speedOrder })
  }
}

/** The user's own CLI on the chat's host, too old for models on Orca's list. */
export type SessionOptionsCliUpdate = {
  agent: AgentCliUpdateAgent
  /** Newest first; models brought by the available update (empty when only channelLag applies). */
  models: readonly AgentCliModelRequirement[]
  /** False when the user runs the update themselves. */
  runnable: boolean
  /** Set when `runnable` is false and an update is available: command to copy or URL to open. */
  manual?: AgentCliManualUpdate | null
  /** Models that even the newest release on this install channel does not yet bring. */
  channelLag?: AgentCliChannelLag | null
  phase: 'idle' | 'running' | 'failed'
  start: () => void
  /** Opens the failed run's output; its Try again runs `start`. */
  openFailure: () => void
}

/** A model switch can need Standard without the owner having picked a new default speed. */
export type SessionOptionWriteOptions = { implicitSpeed?: boolean }

export type SessionOptionPickerWrite = (
  descriptor: SessionOptionDescriptor,
  value: SessionOptionValue,
  options?: SessionOptionWriteOptions
) => void

export type SessionOptionsSurface = {
  demandModelCatalog?: () => void
  /** Asks the host whether the chat's own agent CLI is behind; a picker showing another agent asks for that one. */
  checkCliUpdate?: () => void
  /** Absent for Orca's own CLI copy and a Command override, and while no listed model needs an update. */
  cliUpdate?: SessionOptionsCliUpdate
  /** Live local admission for a structured action, before consuming its composer trigger. */
  admits?: (id: string, value: SessionOptionValue) => boolean
  getSnapshot(): SessionOptionDescriptor[]
  /** Apply an absolute target; known flip-only options use their tracked baseline. */
  setOption(
    id: string,
    value: SessionOptionValue,
    options?: SessionOptionWriteOptions
  ): Promise<SessionOptionSetResult>
  /** Invoke the value-less action exposed by the current descriptor. */
  invokeAction(id: string): Promise<SessionOptionSetResult>
  subscribe(listener: (snapshot: SessionOptionDescriptor[]) => void): () => void
}

/** An effort no list confirms, under a model the list lacks: shown as text, not a control. */
export function isReadOnlySessionOptionValue(descriptor: SessionOptionDescriptor): boolean {
  return (
    descriptor.id === 'effort' &&
    descriptor.kind.type === 'select' &&
    !descriptor.settable &&
    !descriptor.action &&
    descriptor.kind.choices.length === 1
  )
}
