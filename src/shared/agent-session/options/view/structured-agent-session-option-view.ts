import { structuredLaunchRequestedOptions } from '../../../native-chat/input/session-options/native-chat-session-option-defaults'
import {
  commitStructuredAgentSessionOptionValues,
  type StructuredAgentSessionOptionState
} from '../structured-agent-session-options'
import {
  structuredAgentSessionOptionSnapshot,
  structuredAgentSessionDescribedModel
} from './structured-agent-session-option-snapshot'
import type { SessionOptionDescriptor } from '../../../native-chat/input/native-chat-session-options'
import {
  cloneStructuredAgentSessionOptionRecord,
  createStructuredAgentSessionOptionRecord,
  structuredAgentSessionModelId,
  structuredAgentSessionOwnValue
} from '../reconciliation/structured-agent-session-option-state'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../agent-launch/permissions/agent-chat-permission-mode-option-id'
import { appliesConfiguredEffortUnpicked } from '../model-catalog/agent-model-catalog-ownership'
import { ANTIGRAVITY_EFFORT_LEVELS } from '../catalog-providers/agent-session-option-catalog-antigravity'

/** Query base or immutable launch seed, with finite controller operations above it.
 *  Display provenance stays separate from accepted input while catalog labels load. */
export function structuredAgentSessionOptionView(
  state: StructuredAgentSessionOptionState,
  seed: Readonly<Record<string, string>> | undefined,
  held: Readonly<Record<string, string>>,
  explicit?: Readonly<Record<string, string>>
): StructuredAgentSessionOptionState {
  if (state.optionsAnswerPresent) {
    seed = undefined
    explicit = undefined
  }
  const requested = structuredLaunchRequestedOptions({ explicit, seed, held })
  // Only a requested model replaces the shown selection; other requested choices overlay it.
  if (requested?.model !== undefined) {
    return commitStructuredAgentSessionOptionValues(
      { ...state, record: createStructuredAgentSessionOptionRecord(state.record.agent) },
      requested
    )
  }
  const {
    [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: heldPermission,
    interactionMode,
    ...heldSelection
  } = held
  const {
    [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: _requestedPermission,
    interactionMode: _requestedInteractionMode,
    ...requestedSelection
  } = requested ?? {}
  const modelView = modelOptionView(state, seed, { ...requestedSelection, ...heldSelection })
  const requestedMode = interactionMode ?? requested?.interactionMode
  const view =
    requestedMode === undefined
      ? modelView
      : commitStructuredAgentSessionOptionValues(
          { ...modelView, record: cloneStructuredAgentSessionOptionRecord(modelView.record) },
          { interactionMode: requestedMode }
        )
  const permissionMode =
    heldPermission ??
    state.permissionMode ??
    requested?.[AGENT_CHAT_PERMISSION_MODE_OPTION_ID] ??
    seed?.[AGENT_CHAT_PERMISSION_MODE_OPTION_ID] ??
    null
  return view.permissionMode === permissionMode ? view : { ...view, permissionMode }
}

export function structuredAgentSessionShownSnapshot(
  state: StructuredAgentSessionOptionState
): SessionOptionDescriptor[] {
  const view = structuredAgentSessionOptionView(state, undefined, {})
  const snapshot = structuredAgentSessionOptionSnapshot(view)
  const modelOption = snapshot.find((descriptor) => descriptor.id === 'model')
  const model = modelOption?.kind.currentValue
  const descriptor = snapshot.find((entry) => entry.id === 'effort')
  // The configured level is the settings' launch, not the model's: only an unpicked chat that has
  // not started yet runs it. Older hosts omit the start flag; there a resumed chat is the signal.
  const configuredLaunch = appliesConfiguredEffortUnpicked(view.record.agent)
  if (
    view.record.values.effort !== undefined ||
    descriptor?.valueSource === 'reported' ||
    (configuredLaunch && notStarted(view) && descriptor?.valueSource === 'default') ||
    typeof model !== 'string' ||
    descriptor?.kind.type !== 'select'
  ) {
    return snapshot
  }
  const described = structuredAgentSessionDescribedModel(view, model)
  const effort = described?.options.find((option) => option.id === 'effort')?.kind
  const declaration = configuredLaunch ? undefined : described?.declaredDefaultEffort
  const fallback =
    declaration !== undefined
      ? declaration
      : view.record.agent === 'codex' &&
          view.verifiedModelIds?.includes(model) &&
          effort?.type === 'select' &&
          effort.defaultIsCliDefault
        ? effort.defaultValue
        : undefined
  const currentValue =
    fallback &&
    effort?.type === 'select' &&
    (declaration === undefined || effort.choices.some((choice) => choice.value === fallback))
      ? fallback
      : undefined
  if (descriptor.kind.currentValue === currentValue) {
    return snapshot
  }
  const kind = descriptor.kind
  // Observations supply display context; capture reads accepted literal input separately.
  return snapshot.map((entry) =>
    entry === descriptor
      ? {
          ...entry,
          valueSource: currentValue ? 'default' : 'unknown',
          kind: { ...kind, currentValue }
        }
      : entry
  )
}

/** Older hosts omit the start flag; there a resumed chat is the signal. */
function notStarted(view: StructuredAgentSessionOptionState): boolean {
  return (
    view.sessionNeverStarted === true ||
    (view.sessionNeverStarted === undefined && !view.defaultsUnsent)
  )
}

const AGY_LEVELS: readonly string[] = ANTIGRAVITY_EFFORT_LEVELS
const levelRank = (level: string) => AGY_LEVELS.indexOf(level)

/** agy keeps its level across a model switch and rounds down to one the new model offers (probed on
 *  agy 1.5.28). An unstarted chat's model pick makes that level its own pick, so the level shown is
 *  the one sent and run; undefined when its pick already applies or no level is known. */
export function structuredAgentSessionCarriedEffort(
  view: StructuredAgentSessionOptionState,
  model: string
): string | undefined {
  if (!appliesConfiguredEffortUnpicked(view.record.agent) || !notStarted(view)) {
    return undefined
  }
  const described = structuredAgentSessionDescribedModel(view, model)
  const kind = described?.options.find((option) => option.id === 'effort')?.kind
  const offered = kind?.type === 'select' ? kind.choices.map((choice) => choice.value) : []
  const picked = view.record.values.effort?.value
  const shown = structuredAgentSessionShownSnapshot(view).find((entry) => entry.id === 'effort')
  const level =
    (typeof picked === 'string' ? picked : undefined) ??
    (shown?.valueSource === 'default' && shown.kind.type === 'select'
      ? shown.kind.currentValue
      : undefined) ??
    described?.declaredDefaultEffort ??
    undefined
  if (!level || offered.length === 0) {
    return undefined
  }
  const carried = offered.includes(level) ? level : roundDown(level, offered)
  return carried === picked ? undefined : carried
}

/** The nearest offered level below; with none below, the lowest offered. */
function roundDown(level: string, offered: readonly string[]): string | undefined {
  const highestFirst = [...offered].sort((a, b) => levelRank(b) - levelRank(a))
  return highestFirst.find((entry) => levelRank(entry) < levelRank(level)) ?? highestFirst.at(-1)
}

const MODEL_SCOPED_OPTION_IDS: readonly string[] = ['effort', 'fastMode', 'serviceTier']

/** For Antigravity, whose listed levels are each model's whole menu: whether a pick still applies
 *  under a picked model. A model-scoped value applies only where that model's menu offers it; other
 *  picks, and models the catalog does not describe, keep theirs. Other agents keep every pick. */
export function structuredAgentSessionModelOffers(
  view: StructuredAgentSessionOptionState,
  model: string
): ((key: string, value: string) => boolean) | undefined {
  if (!appliesConfiguredEffortUnpicked(view.record.agent)) {
    return undefined
  }
  const described = structuredAgentSessionDescribedModel(view, model)
  return (key, value) => {
    if (!described || !MODEL_SCOPED_OPTION_IDS.includes(key)) {
      return true
    }
    const kind = described.options.find((option) => option.id === key)?.kind
    return kind?.type === 'select'
      ? kind.choices.some((c) => c.value === value)
      : kind !== undefined
  }
}

function modelOptionView(
  state: StructuredAgentSessionOptionState,
  seed: Readonly<Record<string, string>> | undefined,
  held: Readonly<Record<string, string>>
): StructuredAgentSessionOptionState {
  const unconfirmedSeed =
    seed !== undefined && structuredAgentSessionModelId(state.record, 'own') === null
  const hasHeld = Object.keys(held).length > 0
  if (!state.catalog || (!unconfirmedSeed && !hasHeld)) {
    return state
  }
  let view: StructuredAgentSessionOptionState = {
    ...state,
    record: cloneStructuredAgentSessionOptionRecord(state.record)
  }
  if (unconfirmedSeed) {
    view = commitStructuredAgentSessionOptionValues(view, seed, 'seeded')
  }
  return commitStructuredAgentSessionOptionValues(view, held)
}

/** Claude keeps the legacy baseline for older hosts; current hosts never send a shown default or a report. */
export function structuredAgentSessionSendSelection(
  view: StructuredAgentSessionOptionState
): Record<string, string> | undefined {
  if (view.record.agent !== 'claude') {
    return undefined
  }
  const snapshot =
    view.catalog?.defaultModelIsCliDefault === true && !view.defaultsUnsent
      ? structuredAgentSessionOptionSnapshot(view)
      : []
  const shown = (id: string): string | undefined => {
    const kind = snapshot.find((descriptor) => descriptor.id === id)?.kind
    return kind?.type === 'select' ? kind.currentValue : undefined
  }
  const accepted = view.acceptedInputSources
  const tracked = view.record.values.model
  // A local pick the host has not saved yet still counts; a report does not.
  const model =
    accepted === undefined
      ? (structuredAgentSessionOwnValue(view.record, 'model') ?? shown('model'))
      : accepted.model || (tracked && tracked.source !== 'reported')
        ? structuredAgentSessionOwnValue(view.record, 'model')
        : undefined
  const effort =
    accepted !== undefined
      ? accepted.effort
        ? view.record.values.effort?.value
        : undefined
      : (structuredAgentSessionOwnValue(view.record, 'effort') ?? shown('effort'))
  return model || effort
    ? { ...(model ? { model: String(model) } : {}), ...(effort ? { effort: String(effort) } : {}) }
    : undefined
}

const MESSAGE_SELECTION_OPTION_IDS = [
  'model',
  'effort',
  'fastMode',
  'serviceTier',
  'interactionMode'
] as const

/** Exact capture uses accepted origins; absent metadata keeps the older host contract. */
export function structuredAgentSessionMessageSelection(
  view: StructuredAgentSessionOptionState
): Record<string, string> {
  const selection: Record<string, string> = {}
  const snapshot = structuredAgentSessionOptionSnapshot(view)
  for (const id of MESSAGE_SELECTION_OPTION_IDS) {
    const descriptor = snapshot.find((entry) => entry.id === id)
    if (view.acceptedInputSources !== undefined) {
      if (!view.acceptedInputSources[id]) {
        continue
      }
    } else if (
      (id === 'model' || id === 'effort') &&
      view.defaultsUnsent &&
      descriptor?.valueSource === 'default'
    ) {
      continue
    }
    const raw =
      (id === 'effort' && view.acceptedInputSources !== undefined) ||
      (view.record.agent === 'pi' && (id === 'model' || id === 'effort'))
        ? view.record.values[id]?.value
        : undefined
    const value =
      id === 'effort' && view.acceptedInputSources !== undefined
        ? raw
        : (raw ??
          descriptor?.kind.currentValue ??
          (view.acceptedInputSources !== undefined ? view.record.values[id]?.value : undefined))
    if (value !== undefined) {
      selection[id] = String(value)
    }
  }
  return selection
}

/** Send authoritative `selection` only once host options or a settled launch base is known. */
export function structuredAgentSessionMessageSendControl(
  view: StructuredAgentSessionOptionState,
  hasLaunchBase: boolean
): { selection?: Record<string, string>; options?: Record<string, string> } {
  const selection = structuredAgentSessionMessageSelection(view)
  if (view.optionsAnswerPresent === true ? !view.acceptedInputsStale : hasLaunchBase) {
    return { selection }
  }
  const picked: Record<string, string> = {}
  for (const id of MESSAGE_SELECTION_OPTION_IDS) {
    if (view.acceptedInputSources?.[id] === 'picked' && selection[id] !== undefined) {
      picked[id] = selection[id]
    }
  }
  return Object.keys(picked).length > 0 ? { options: picked } : {}
}
