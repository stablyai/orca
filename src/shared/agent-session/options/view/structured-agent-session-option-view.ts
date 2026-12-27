import { isCodexFastId } from '../reconciliation/structured-agent-session-effective-tier'
import { structuredLaunchRequestedOptions } from '../../../native-chat/input/session-options/native-chat-session-option-defaults'
import {
  commitStructuredAgentSessionOption,
  commitStructuredAgentSessionOptionValues,
  type StructuredAgentSessionOptionState
} from '../structured-agent-session-options'
import {
  structuredAgentSessionOptionSnapshot,
  structuredAgentSessionDescribedModel,
  structuredAgentSessionDisplayCatalog
} from './structured-agent-session-option-snapshot'
import {
  remembersInteractiveChatPicks,
  type SessionOptionDescriptor
} from '../../../native-chat/input/native-chat-session-options'
import {
  cloneStructuredAgentSessionOptionRecord,
  createStructuredAgentSessionOptionRecord,
  structuredAgentSessionModelId,
  structuredAgentSessionOwnValue
} from '../reconciliation/structured-agent-session-option-state'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../agent-launch/permissions/agent-chat-permission-mode-option-id'
import { antigravityCarriedLevel } from '../catalog-providers/agent-session-option-catalog-antigravity'
import {
  listedOptionDefault,
  isFastServiceTier
} from '../model-catalog/structured-agent-session-discovered-model'
import { catalogEffortLevels } from '../reconciliation/structured-agent-session-effective-effort'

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
  const agent = state.record.agent
  const requested = explicit && structuredLaunchRequestedOptions({ agent, explicit, seed, held })
  // Only a requested model replaces the shown selection; other requested choices overlay it.
  if (requested?.model !== undefined) {
    return withCarriedEffort(
      commitStructuredAgentSessionOptionValues(
        { ...state, record: createStructuredAgentSessionOptionRecord(state.record.agent) },
        requested
      )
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
  return withCarriedEffort(
    view.permissionMode === permissionMode ? view : { ...view, permissionMode }
  )
}

/** agy opens a model at a level of its own choosing. An unstarted chat with a model and no level
 *  holds the settings' level as agy carries it to that model, so it is shown and sent as the chat's
 *  own, however the model was set. */
function withCarriedEffort(
  view: StructuredAgentSessionOptionState
): StructuredAgentSessionOptionState {
  if (
    view.record.agent !== 'antigravity' ||
    !notStarted(view) ||
    view.record.values.effort !== undefined
  ) {
    return view
  }
  const model = structuredAgentSessionModelId(view.record, 'own')
  const catalog = structuredAgentSessionDisplayCatalog(view)
  const settings = catalog?.models
    .find((entry) => entry.isDefault)
    ?.options.find((option) => option.id === 'effort')?.kind
  if (
    !model ||
    !catalog?.defaultModelIsCliDefault ||
    settings?.type !== 'select' ||
    !settings.defaultIsCliDefault
  ) {
    return view
  }
  const effort = antigravityCarriedLevel(
    settings.defaultValue,
    catalogEffortLevels(structuredAgentSessionDescribedModel(view, model)?.options ?? []) ?? []
  )
  // Held as the model is, so a send that carries only picks carries both or neither.
  return effort
    ? commitStructuredAgentSessionOption(
        { ...view, record: cloneStructuredAgentSessionOptionRecord(view.record) },
        'effort',
        effort,
        view.acceptedInputSources?.model === 'picked' ? 'picked' : 'seeded'
      )
    : view
}

export function structuredAgentSessionShownSnapshot(
  state: StructuredAgentSessionOptionState
): SessionOptionDescriptor[] {
  const view = structuredAgentSessionOptionView(state, undefined, {})
  const snapshot = structuredAgentSessionOptionSnapshot(view)
  const modelOption = snapshot.find((descriptor) => descriptor.id === 'model')
  const model = modelOption?.kind.currentValue
  if (typeof model !== 'string') {
    return snapshot
  }
  const fastMode = view.record.values.fastMode?.value
  const speed =
    view.record.agent === 'codex' &&
    notStarted(view) &&
    (view.catalogNamesConfiguredModel || fastMode !== undefined) &&
    !view.record.values.serviceTier
      ? snapshot.find((entry) => entry.id === 'serviceTier')
      : undefined
  const speedModel = speed && structuredAgentSessionDescribedModel(view, model)
  // Show the speed the workspace would run without making it a pick.
  if (speed?.kind.type === 'select') {
    const option = speedModel?.options.find((entry) => entry.id === 'serviceTier')
    const tier = option && listedOptionDefault(option, fastMode)
    if (tier) {
      speed.kind.currentValue = tier
      speed.valueSource = 'default'
    }
  }
  const descriptor = snapshot.find((entry) => entry.id === 'effort')
  if (
    view.record.values.effort !== undefined ||
    descriptor?.valueSource === 'reported' ||
    // An unstarted Antigravity chat with no model runs its settings' model at their level.
    (view.record.agent === 'antigravity' &&
      notStarted(view) &&
      descriptor?.valueSource === 'default') ||
    descriptor?.kind.type !== 'select'
  ) {
    return snapshot
  }
  const described = speedModel ?? structuredAgentSessionDescribedModel(view, model)
  const effort = described?.options.find((option) => option.id === 'effort')?.kind
  const declaration = described?.declaredDefaultEffort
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

/** The host's answer says so; before it, only a view that opened the chat as new. An older host's
 *  answer omits the flag, so its chats count as started. */
function notStarted(view: StructuredAgentSessionOptionState): boolean {
  return view.optionsAnswerPresent ? view.sessionNeverStarted === true : view.newChat === true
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
    let initial = seed
    if (
      remembersInteractiveChatPicks(state.record.agent) &&
      seed.model &&
      held.model &&
      held.model !== seed.model
    ) {
      const { effort: _effort, ...rest } = seed
      initial = rest
    }
    view = commitStructuredAgentSessionOptionValues(view, initial, 'seeded')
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

// Only an actual Standard choice or a hidden Fast needs an override. Flex can run without a control.
export function codexStandardOverride(
  view: StructuredAgentSessionOptionState,
  rows: SessionOptionDescriptor[]
): 'default' | 'unpicked' | undefined {
  const tier = view.record.values.serviceTier?.value ?? view.record.values.fastMode?.value
  if (tier === 'default' || tier === false) {
    return 'default'
  }
  const speed = rows.find((row) => row.id === 'serviceTier' || row.id === 'fastMode')
  const shown = speed?.kind.currentValue
  const listed = view.catalogSource === 'host' || view.catalogSource === 'live'
  if ((shown && shown !== 'default') || (!speed && (!listed || view.listingInProgress))) {
    return
  }
  if (view.record.values.serviceTier?.source === 'reported') {
    return
  }
  if (tier === undefined) {
    return !speed && view.olderHost && view.sessionNeverStarted === false ? 'default' : 'unpicked'
  }
  return tier === true || isCodexFastId(tier) ? 'default' : undefined
}

/** Exact capture uses accepted origins; absent metadata keeps the older host contract. */
export function structuredAgentSessionMessageSelection(
  view: StructuredAgentSessionOptionState,
  snapshot = structuredAgentSessionOptionSnapshot(view)
): Record<string, string> {
  const selection: Record<string, string> = {}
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
      (id === 'serviceTier' && view.record.agent === 'codex' && !descriptor) ||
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
  if (view.record.agent === 'codex') {
    const override = codexStandardOverride(view, snapshot)
    if (override === 'default' || view.acceptedInputSources?.fastMode === 'policy') {
      delete selection.fastMode
    }
    if (override === 'default') {
      selection.serviceTier = 'default'
    }
  }
  return selection
}

/** Send authoritative `selection` only once host options or a settled launch base is known. */
export function structuredAgentSessionMessageSendControl(
  view: StructuredAgentSessionOptionState,
  hasLaunchBase: boolean
): { selection?: Record<string, string>; options?: Record<string, string> } {
  const rows =
    view.record.agent === 'codex' && view.record.values.fastMode?.value === true
      ? structuredAgentSessionShownSnapshot(view)
      : structuredAgentSessionOptionSnapshot(view)
  const selection = structuredAgentSessionMessageSelection(view, rows)
  if (view.optionsAnswerPresent === true ? !view.acceptedInputsStale : hasLaunchBase) {
    return { selection }
  }
  const picked: Record<string, string> = {}
  for (const id of MESSAGE_SELECTION_OPTION_IDS) {
    if (view.acceptedInputSources?.[id] === 'picked' && selection[id] !== undefined) {
      picked[id] = selection[id]
    }
  }
  if (view.record.agent === 'codex' && !picked.serviceTier && !picked.fastMode) {
    const stale = view.acceptedInputsStale && view.acceptedInputSources?.fastMode !== 'picked'
    if (!stale && selection.serviceTier === 'default') {
      picked.serviceTier = 'default'
    } else if (
      (view.newChat || stale) &&
      !view.listingInProgress &&
      (view.catalogSource === 'host' || view.catalogSource === 'live') &&
      !rows.some(
        ({ id, kind }) =>
          id === 'fastMode' ||
          (id === 'serviceTier' && kind.type === 'select' && kind.choices.some(isFastServiceTier))
      )
    ) {
      // Only the host knows the actual saved tier. The execution codec strips this send hint.
      picked.skipChatFast = 'true'
    }
  }
  return Object.keys(picked).length > 0 ? { options: picked } : {}
}
