import { nativeChatListlessModellessOptions } from '../../../native-chat/input/session-options/native-chat-session-option-values-without-model'
import type {
  AgentSessionOptionCatalog,
  CatalogModel,
  CatalogOption
} from '../catalog-providers/agent-session-option-catalog-types'
import {
  nativeChatSessionOptionDescriptors,
  withTrackedNativeChatModel,
  type NativeChatShownModel
} from '../../../native-chat/input/session-options/native-chat-session-option-snapshot'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../../native-chat/input/native-chat-session-options'
import type { TrackedNativeChatSessionOption } from '../../../native-chat/input/session-options/native-chat-session-option-state'
import {
  catalogEffortLevels,
  effectiveAgentEffort
} from '../reconciliation/structured-agent-session-effective-effort'
import { effectiveServiceTier } from '../reconciliation/structured-agent-session-effective-tier'
import { serviceTierOption } from '../model-catalog/structured-agent-session-discovered-model'
import {
  structuredAgentSessionModelId,
  type StructuredAgentSessionOptionRecord
} from '../reconciliation/structured-agent-session-option-state'
import { withUnlistedEffort } from '../model-catalog/structured-agent-session-unlisted-effort'
import { unlistedModelLabel } from '../model-catalog/model-id-label'
import { listedModelDescribing } from '../model-catalog/structured-agent-session-listed-model'
import { structuredAgentSessionPermissionDescriptor } from '../permissions/structured-agent-session-permission-option'
import { structuredAgentSessionInteractionDescriptor } from '../permissions/agent-session-interaction-mode'
import type { StructuredAgentSessionOptionState } from '../structured-agent-session-options'
import { modelPlaceholder } from './structured-agent-session-model-placeholder'
import {
  ULTRACODE_EFFORT,
  ULTRACODE_EFFORT_LEVEL
} from '../../../native-chat/input/session-options/native-chat-effort-levels'

/** A session that lists no models picks one itself; display-only, so Send never captures it. */
const AGENT_CHOSEN_MODEL: SessionOptionDescriptor = {
  id: 'model',
  label: 'Model',
  category: 'model',
  kind: { type: 'select', choices: [], placeholder: 'Auto' },
  valueSource: 'unknown',
  transport: 'agent-session',
  settable: false
}

/** Name a catalog default only when the host says this launch runs it; otherwise use it solely for controls. */
export function structuredAgentSessionShownModel(
  catalog: AgentSessionOptionCatalog,
  models: readonly CatalogModel[],
  record: StructuredAgentSessionOptionRecord
): { shown: NativeChatShownModel; controlsModelId: string | null; isCliDefault: boolean } {
  const own = structuredAgentSessionModelId(record, 'own')
  const supplied = structuredAgentSessionModelId(record, 'any')
  const defaultId =
    own || !catalog.defaultModelIsCliDefault
      ? null
      : (supplied ?? models.find((model) => model.isDefault)?.id ?? null)
  const currentId = own ?? defaultId
  return {
    shown: {
      currentId,
      valueSource: own
        ? (record.values.model?.source ?? 'unknown')
        : defaultId
          ? 'default'
          : 'unknown',
      tracked: own ? record.values.model : undefined
    },
    controlsModelId: currentId ?? supplied,
    isCliDefault: currentId !== null && currentId === defaultId
  }
}

/** Only the chat’s verified listing describes a model; an unlisted chat model has no inferred capabilities. */
export function structuredAgentSessionDescribedModel(
  state: Pick<StructuredAgentSessionOptionState, 'catalog' | 'verifiedModelIds'>,
  modelId: string
): CatalogModel | undefined {
  return listedModelDescribing(state.catalog?.models ?? [], state.verifiedModelIds, modelId)
}

const tierChoices = (option: CatalogOption | undefined): string[] =>
  option?.id === 'serviceTier' && option.kind.type === 'select'
    ? option.kind.choices.map((choice) => choice.value)
    : []

/** Apply host tier rules; older hosts retain their reported Flex behavior. */
function valuesUnderControls(
  catalog: AgentSessionOptionCatalog,
  controls: readonly CatalogOption[],
  values: Readonly<Record<string, TrackedNativeChatSessionOption>>,
  olderHost: boolean
): Readonly<Record<string, TrackedNativeChatSessionOption>> {
  const tier = values.serviceTier?.value
  const control = controls.find((option) => option.id === 'serviceTier')
  if (
    typeof tier !== 'string' ||
    !control ||
    values.serviceTier?.source === 'applied' ||
    values.model?.source === 'default' ||
    (olderHost && tier === 'flex')
  ) {
    return values
  }
  const effective = effectiveServiceTier({
    tier,
    modelTiers: tierChoices(control),
    listedTiers: catalog.models.flatMap((model) => model.options.flatMap(tierChoices)),
    // The answer's tier is the agent's own report when no listed model offers it.
    reported: true
  })
  return effective === tier
    ? values
    : { ...values, serviceTier: { value: effective, source: 'default' } }
}

export function structuredAgentSessionDrawnValues(
  state: StructuredAgentSessionOptionState
): Readonly<Record<string, TrackedNativeChatSessionOption>> {
  return drawnModelControls(state)?.values ?? state.record.values
}

/** Current draft/catalog observations extend display authority without changing accepted input. */
export function structuredAgentSessionDisplayCatalog(
  state: StructuredAgentSessionOptionState
): AgentSessionOptionCatalog | null {
  const catalog = state.catalog
  return catalog &&
    state.catalogSource !== 'seed' &&
    state.sessionNeverStarted === true &&
    state.catalogNamesConfiguredModel === true &&
    catalog.models.some((model) => model.isDefault)
    ? { ...catalog, defaultModelIsCliDefault: true }
    : catalog
}

function drawnModelControls(state: StructuredAgentSessionOptionState) {
  const { record } = state
  const displayCatalog = structuredAgentSessionDisplayCatalog(state)
  if (
    !displayCatalog ||
    (state.catalogSource === 'seed' && structuredAgentSessionModelId(record, 'own') === null)
  ) {
    return null
  }
  // Before discovery, name only accepted input; static rows cannot supply installed capabilities.
  const catalog =
    state.catalogSource === 'seed' ? { ...displayCatalog, models: [] } : displayCatalog
  const models = withTrackedNativeChatModel(catalog, catalog.models, {
    agent: record.agent,
    model: record.values.model
  })
  const shown = structuredAgentSessionShownModel(catalog, models, record)
  // A listed row describes the chat's model by id or resolved name; stand-ins keep their own options.
  const controls = shown.controlsModelId
    ? (structuredAgentSessionDescribedModel(
        { catalog, verifiedModelIds: state.verifiedModelIds },
        shown.controlsModelId
      )?.options ??
      models.find((model) => model.id === shown.controlsModelId)?.options ??
      [])
    : modellessControls(catalog, record)
  // Normalize only under the named model’s listed controls; stand-ins/unlisted models preserve host values.
  const normalises =
    shown.shown.currentId !== null &&
    structuredAgentSessionDescribedModel(
      { catalog, verifiedModelIds: state.verifiedModelIds },
      shown.shown.currentId
    ) !== undefined
  let values = normalises
    ? valuesUnderControls(catalog, controls, record.values, state.olderHost === true)
    : record.values
  if (record.agent === 'pi' && state.reportedEffort !== undefined) {
    values = { ...values, effort: { value: state.reportedEffort, source: 'reported' } }
  }
  const requested = values.effort
  if (
    normalises &&
    record.agent === 'pi' &&
    typeof requested?.value === 'string' &&
    requested.source !== 'reported'
  ) {
    const effort = effectiveAgentEffort(requested.value, catalogEffortLevels(controls))
    if (effort && effort !== requested.value) {
      values = { ...values, effort: { ...requested, value: effort } }
    }
  }
  return {
    catalog,
    models,
    ...shown,
    controls,
    values: withListedContextWindow(controls, withOwnUltracode(controls, values))
  }
}

/** A saved size belongs to the models that list it; any other model shows its own. */
function withListedContextWindow(
  controls: readonly CatalogOption[],
  values: Readonly<Record<string, TrackedNativeChatSessionOption>>
): Readonly<Record<string, TrackedNativeChatSessionOption>> {
  const { contextWindow, ...rest } = values
  const sizes = controls.find((option) => option.id === 'contextWindow')?.kind
  return !contextWindow ||
    (sizes?.type === 'select' && sizes.choices.some(({ value }) => value === contextWindow.value))
    ? values
    : rest
}

/** A chat saved before Ultracode was a setting of its own holds it as an effort. */
function withOwnUltracode(
  controls: readonly CatalogOption[],
  values: Readonly<Record<string, TrackedNativeChatSessionOption>>
): Readonly<Record<string, TrackedNativeChatSessionOption>> {
  const { effort } = values
  return effort?.value === ULTRACODE_EFFORT && controls.some(({ id }) => id === 'ultracode')
    ? {
        ...values,
        effort: { ...effort, value: ULTRACODE_EFFORT_LEVEL },
        ultracode: values.ultracode ?? { ...effort, value: true }
      }
    : values
}

/** Without model evidence, a saved speed some model lists stays shown so Standard can turn it off. */
function modellessControls(
  catalog: AgentSessionOptionCatalog,
  record: StructuredAgentSessionOptionRecord
): CatalogOption[] {
  const tier = record.values.serviceTier?.value
  if (typeof tier !== 'string' || tier === 'default') {
    return []
  }
  const named = catalog.models
    .flatMap((model) => model.options)
    .flatMap((option) =>
      option.id === 'serviceTier' && option.kind.type === 'select' ? option.kind.choices : []
    )
    .find((choice) => choice.value === tier)
  return named ? [serviceTierOption([named])] : []
}

function modelOptionSnapshot(state: StructuredAgentSessionOptionState): SessionOptionDescriptor[] {
  if (!state.catalog) {
    return []
  }
  const drawn = drawnModelControls(state)
  // Wait for host labels instead of flashing built-in names the answer may replace.
  if (!drawn) {
    return [modelPlaceholder(state)]
  }
  const { catalog, models, shown, controlsModelId, isCliDefault, controls, values } = drawn
  const snapshot = nativeChatSessionOptionDescriptors({
    agent: state.record.agent,
    catalog,
    models,
    legacyInventory: catalog.models,
    mode: 'live',
    modelLabel: 'Model',
    liveTransport: 'agent-session',
    model: shown,
    controlsModelId,
    controls: models.length === 0 ? nativeChatListlessModellessOptions(catalog) : controls,
    values,
    modelIsCliDefault: isCliDefault
  })
  if (snapshot.length === 0 && state.catalogSource !== 'live') {
    return [modelPlaceholder(state)]
  }
  const shownSnapshot = withUnlistedEffort(
    catalog,
    controlsModelId,
    values.effort,
    state.verifiedModelIds,
    snapshot,
    state.record.agent
  )
  return snapshot.length === 0 || models.length === 0
    ? [AGENT_CHOSEN_MODEL, ...shownSnapshot]
    : shownSnapshot
}

/** The pill and the checked row name the fallback; an unlisted one is named like the agent's listed rows. */
function withFallbackModel(
  option: SessionOptionDescriptor,
  model: string,
  agent: string
): SessionOptionDescriptor {
  const { kind } = option
  if (agent === 'omp') {
    if (kind.type !== 'select' || model === kind.currentValue) {
      return option
    }
    const selected = kind.choices.find((choice) => choice.value === kind.currentValue)
    const label =
      kind.choices.find((choice) => choice.value === model)?.label ??
      unlistedModelLabel(agent, model)
    return selected
      ? {
          ...option,
          answeringModelLabel: label === selected.label ? model : label
        }
      : option
  }
  if (kind.type !== 'select' || kind.choices.some((choice) => choice.value === model)) {
    return { ...option, fallbackModel: model }
  }
  const choice = { value: model, label: unlistedModelLabel(agent, model), description: model }
  return { ...option, fallbackModel: model, kind: { ...kind, choices: [...kind.choices, choice] } }
}

export function structuredAgentSessionOptionSnapshot(
  state: StructuredAgentSessionOptionState
): SessionOptionDescriptor[] {
  const permission = structuredAgentSessionPermissionDescriptor(state)
  const options = modelOptionSnapshot(state).map((option) =>
    state.fastModeRestricted && option.id === 'fastMode'
      ? { ...option, settable: false }
      : option.id === 'model' && state.fallbackModel
        ? withFallbackModel(option, state.fallbackModel, state.record.agent)
        : option
  )
  const interaction = structuredAgentSessionInteractionDescriptor(state)
  return [...options, ...(permission ? [permission] : []), ...(interaction ? [interaction] : [])]
}

/** Presentation only until a launch or fence can carry picks. */
export function lockedStructuredAgentSessionOptionSnapshot(
  snapshot: readonly SessionOptionDescriptor[],
  capabilitiesOnly = false
): SessionOptionDescriptor[] {
  return snapshot.map((descriptor) =>
    capabilitiesOnly &&
    !['effort', 'contextWindow', 'ultracode', 'serviceTier', 'fastMode'].includes(descriptor.id)
      ? descriptor
      : { ...descriptor, settable: false, disabledReason: 'available-after-session-start' }
  )
}

export function canSetStructuredAgentSessionOption(
  state: StructuredAgentSessionOptionState,
  id: string,
  value: SessionOptionValue,
  snapshot = structuredAgentSessionOptionSnapshot(state),
  interactionReady = true,
  pending = false
): boolean {
  if (!interactionReady || pending || (id === 'fastMode' && state.fastModeRestricted)) {
    return false
  }
  if (id === 'permissionMode' || id === 'interactionMode') {
    const descriptor = snapshot.find((entry) => entry.id === id)
    return (
      descriptor?.settable === true &&
      descriptor.kind.type === 'select' &&
      (value === 'own'
        ? state.permissionOwnSupported === true
        : descriptor.kind.choices.some((choice) => choice.value === value))
    )
  }
  return (
    (['model', 'effort', 'contextWindow', 'serviceTier', 'personality'].includes(id) &&
      typeof value === 'string' &&
      value.length > 0) ||
    ((id === 'fastMode' || id === 'ultracode') && typeof value === 'boolean')
  )
}
