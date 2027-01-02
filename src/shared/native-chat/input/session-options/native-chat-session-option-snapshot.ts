import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../agent-launch/permissions/agent-chat-permission-mode-option-id'
import { unlistedModelLabel } from '../../../agent-session/options/model-catalog/model-id-label'
import { classifyAgentModels } from '../../../agent-session/options/model-catalog/legacy-agent-models'
import type {
  AgentSessionOptionCatalog,
  CatalogMidSessionApply,
  CatalogModel,
  CatalogOption
} from '../../../agent-session/options/catalog-providers/agent-session-option-catalog-types'
import type {
  NativeChatLiveOptionTransport,
  SessionOptionDescriptor,
  SessionOptionSelectChoice,
  SessionOptionValueSource
} from '../native-chat-session-options'
import {
  isFlipOnlyMidSession,
  type NativeChatSessionOptionRecord,
  type TrackedNativeChatSessionOption
} from './native-chat-session-option-state'
import {
  nativeChatListlessModellessOptions,
  nativeChatOptionsWithoutModel
} from './native-chat-session-option-values-without-model'
import { disambiguateModelChoiceLabels } from './native-chat-model-choice-labels'
import {
  supportedEffortChoices,
  supportedEffortDefault
} from '../../../agent-session/options/model-catalog/structured-agent-session-discovered-model'

export type NativeChatSessionOptionMode = 'draft' | 'live'

function choiceWithCurrent(
  choices: readonly SessionOptionSelectChoice[],
  tracked: TrackedNativeChatSessionOption | undefined
): SessionOptionSelectChoice[] {
  const result = [...choices]
  const current = typeof tracked?.value === 'string' ? tracked.value : null
  if (current && !result.some((choice) => choice.value === current)) {
    result.push({ value: current, label: current })
  }
  return result
}

function settableState(args: {
  mode: NativeChatSessionOptionMode
  liveTransport: NativeChatLiveOptionTransport
  apply: { launchArgs?: unknown; composedIntoModel?: true; midSession?: CatalogMidSessionApply }
  composedModelApply?: { midSession?: CatalogMidSessionApply }
}): Pick<SessionOptionDescriptor, 'settable' | 'disabledReason'> {
  if (args.mode === 'draft') {
    return args.apply.launchArgs || args.apply.composedIntoModel
      ? { settable: true }
      : { settable: false, disabledReason: 'available-after-session-start' }
  }
  if (args.liveTransport === 'agent-session') {
    return { settable: true }
  }
  if (args.apply.composedIntoModel && args.composedModelApply?.midSession?.kind === 'command') {
    return { settable: true }
  }
  const midSession = args.apply.midSession
  return midSession && midSession.kind !== 'unsupported'
    ? { settable: true }
    : { settable: false, disabledReason: 'set-when-session-starts' }
}

function actionForApply(
  apply: { midSession?: CatalogMidSessionApply },
  tracked: TrackedNativeChatSessionOption | undefined,
  mode: NativeChatSessionOptionMode,
  liveTransport: NativeChatLiveOptionTransport
): SessionOptionDescriptor['action'] {
  if (mode !== 'live' || liveTransport === 'agent-session') {
    return undefined
  }
  if (apply.midSession?.kind === 'agent-picker') {
    return { type: 'agent-picker' }
  }
  // Unknown flip-only options need actions; tracked baselines permit absolute On/Off controls.
  return isFlipOnlyMidSession(apply.midSession) && !tracked ? { type: 'toggle-command' } : undefined
}

function optionDescriptor(args: {
  option: CatalogOption
  tracked: TrackedNativeChatSessionOption | undefined
  mode: NativeChatSessionOptionMode
  liveTransport: NativeChatLiveOptionTransport
  modelIsCliDefault: boolean
  composedModelApply: AgentSessionOptionCatalog['modelApply']
}): SessionOptionDescriptor | null {
  const { option, tracked, mode, liveTransport, modelIsCliDefault, composedModelApply } = args
  const action = actionForApply(option.apply, tracked, mode, liveTransport)
  const settable = settableState({ mode, liveTransport, apply: option.apply, composedModelApply })
  // Draft options emit flags only with a chosen model; CLI-default values are nameable only when its listing proves them.
  const cliStatesDefault =
    modelIsCliDefault && option.kind.type === 'select' && option.kind.defaultIsCliDefault === true
  const showDefault = !tracked && (cliStatesDefault || (mode === 'draft' && !modelIsCliDefault))
  const valueSource = tracked?.source ?? (showDefault ? 'default' : 'unknown')
  if (option.kind.type === 'select') {
    // Speed offers only the tiers the model lists, as Codex does; a config-only tier still runs.
    const choices =
      option.id === 'serviceTier'
        ? [...option.kind.choices]
        : choiceWithCurrent(option.kind.choices, tracked)
    if (choices.length <= 1) {
      return null
    }
    const currentValue =
      typeof tracked?.value === 'string'
        ? tracked.value
        : showDefault
          ? option.kind.defaultValue
          : undefined
    return {
      id: option.id,
      label: option.label,
      ...(option.description ? { description: option.description } : {}),
      ...(option.category ? { category: option.category } : {}),
      kind: {
        type: 'select',
        ...(currentValue === undefined ? {} : { currentValue }),
        ...(choices.length > option.kind.choices.length
          ? { offeredChoices: option.kind.choices }
          : {}),
        choices
      },
      valueSource,
      transport: liveTransport,
      ...settable,
      ...(action ? { action } : {})
    }
  }
  // A switch has no unknown position. Resolve to defaultValue like composed dispatch, but keep unknown/default provenance so pills cannot claim confirmation.
  const currentValue =
    typeof tracked?.value === 'boolean' ? tracked.value : option.kind.defaultValue
  return {
    id: option.id,
    label: option.label,
    ...(option.description ? { description: option.description } : {}),
    ...(option.category ? { category: option.category } : {}),
    kind: {
      type: 'boolean',
      currentValue
    },
    valueSource,
    transport: liveTransport,
    ...settable,
    ...(action ? { action } : {})
  }
}

// Effort before model config before modes; anything uncategorized sorts last.
const CATEGORY_ORDER: Record<string, number> = {
  thought_level: 0,
  model_config: 1,
  mode: 2
}

/** Shared desktop/mobile option ordering; exclude model and the separately rendered permission pill. */
export function sortNativeChatSessionOptions(
  snapshot: readonly SessionOptionDescriptor[]
): SessionOptionDescriptor[] {
  return snapshot
    .filter(
      (descriptor) =>
        descriptor.category !== 'model' && descriptor.id !== AGENT_CHAT_PERMISSION_MODE_OPTION_ID
    )
    .sort((left, right) => {
      const leftOrder = CATEGORY_ORDER[left.category ?? ''] ?? 3
      const rightOrder = CATEGORY_ORDER[right.category ?? ''] ?? 3
      return leftOrder - rightOrder
    })
}

/** Keep persisted/unlisted aliases and their model-specific options selectable. Both platforms must reconcile before snapshotting. */
export function withTrackedNativeChatModel(
  catalog: AgentSessionOptionCatalog,
  models: readonly CatalogModel[],
  record: Pick<NativeChatSessionOptionRecord, 'agent' | 'model'>,
  /** Controls for an unlisted id; by default only the model-independent ones. */
  unlistedOptions?: (modelId: string) => CatalogOption[] | undefined
): readonly CatalogModel[] {
  const trackedId = typeof record.model?.value === 'string' ? record.model.value : null
  if (!trackedId || models.some((model) => model.id === trackedId)) {
    return models
  }
  const seeded = catalog.models.find((model) => model.id === trackedId)
  return [
    ...models,
    seeded ?? {
      id: trackedId,
      label: unlistedModelLabel(record.agent, trackedId),
      description: trackedId,
      // Only Muse lists no models and keeps its effort here; every other agent's unlisted id gets no options.
      options: unlistedOptions?.(trackedId) ?? nativeChatListlessModellessOptions(catalog)
    }
  ]
}

/** No tracked model means no -m; name the CLI default only when the catalog proves it. */
function cliDefaultModelId(
  catalog: AgentSessionOptionCatalog,
  models: readonly CatalogModel[],
  trackedModelId: string | null
): string | null {
  if (trackedModelId || !catalog.defaultModelIsCliDefault) {
    return null
  }
  return models.find((model) => model.isDefault)?.id ?? null
}

/** Resolve the model shown by the picker so applying options uses the same tracked/default row. */
export function resolveEffectiveNativeChatModelId(
  catalog: AgentSessionOptionCatalog,
  models: readonly CatalogModel[],
  record: NativeChatSessionOptionRecord
): string | null {
  const trackedModelId = typeof record.model?.value === 'string' ? record.model.value : null
  return trackedModelId ?? cliDefaultModelId(catalog, models, trackedModelId)
}

/** The model the trigger names, and where that came from; a null id names none. */
export type NativeChatShownModel = {
  currentId: string | null
  valueSource: SessionOptionValueSource
  tracked: TrackedNativeChatSessionOption | undefined
}

/** The model descriptor, then the controls that apply, each showing the chat's value for it.
 *  Values and controls arrive apart, so a caller decides which model's controls apply. */
export function nativeChatSessionOptionDescriptors(args: {
  agent: string
  catalog: AgentSessionOptionCatalog
  models: readonly CatalogModel[]
  /** Listed rows legacy folding classifies, so a stable catalog is classified once; defaults to models.
   *  A tracked-only stand-in never marks listed rows legacy. */
  legacyInventory?: readonly CatalogModel[]
  mode: NativeChatSessionOptionMode
  modelLabel: string
  liveTransport: NativeChatLiveOptionTransport
  model: NativeChatShownModel
  controlsModelId?: string | null
  controls: readonly CatalogOption[]
  values: Readonly<Record<string, TrackedNativeChatSessionOption | undefined>>
  modelIsCliDefault: boolean
}): SessionOptionDescriptor[] {
  const { agent, catalog, models, mode, modelLabel, liveTransport, model } = args
  // Callers reconcile tracked models into choices first; the trigger must never show an unlisted selection.
  // Legacy rows fold away like the launch picker's; a picker opens the section when the chat is on one.
  const { legacy, hidden } = classifyAgentModels(agent, args.legacyInventory ?? models)
  const labels = disambiguateModelChoiceLabels(models)
  const modelChoices = models.map(({ id, description, hidden: outsideScope }, index) => ({
    value: id,
    label: labels[index] ?? id,
    ...(description ? { description } : {}),
    ...(legacy.has(id) ? { legacy: true as const } : {}),
    ...((outsideScope || hidden.has(id)) && id !== model.currentId ? { hidden: true as const } : {})
  }))
  const modelAction = actionForApply(catalog.modelApply, model.tracked, mode, liveTransport)
  const snapshot: SessionOptionDescriptor[] =
    models.length === 0
      ? []
      : [
          {
            id: 'model',
            label: modelLabel,
            category: 'model',
            kind: {
              type: 'select',
              ...(model.currentId ? { currentValue: model.currentId } : {}),
              ...(!model.currentId && args.controlsModelId
                ? { controlsModelId: args.controlsModelId }
                : {}),
              choices: modelChoices
            },
            valueSource: model.valueSource,
            transport: liveTransport,
            ...settableState({ mode, liveTransport, apply: catalog.modelApply }),
            ...(modelAction ? { action: modelAction } : {})
          }
        ]
  const controlsModelId = args.controlsModelId ?? model.currentId
  const controls = args.controls.map((option) => {
    if (option.id !== 'effort' || option.kind.type !== 'select' || !controlsModelId) {
      return option
    }
    const choices = supportedEffortChoices(agent, controlsModelId, option.kind.choices)
    return {
      ...option,
      kind: {
        ...option.kind,
        choices,
        defaultValue: supportedEffortDefault(
          agent,
          controlsModelId,
          choices,
          option.kind.defaultValue
        )!
      }
    }
  })
  for (const option of controls) {
    const tracked =
      option.id === 'effort' &&
      controlsModelId &&
      args.values[option.id]?.value === 'low' &&
      agent === 'grok' &&
      controlsModelId === 'grok-4.7'
        ? {
            ...args.values[option.id]!,
            value: option.kind.type === 'select' ? option.kind.defaultValue : ''
          }
        : args.values[option.id]
    const descriptor = optionDescriptor({
      option,
      tracked,
      mode,
      liveTransport,
      modelIsCliDefault: args.modelIsCliDefault,
      composedModelApply: catalog.modelApply
    })
    if (descriptor) {
      snapshot.push(descriptor)
    }
  }
  return snapshot
}

/** A terminal chat's picker, whose values are remembered per model. */
export function buildNativeChatSessionOptionSnapshot(args: {
  catalog: AgentSessionOptionCatalog
  models: readonly CatalogModel[]
  /** Discovered rows before tracked stand-ins are added; see nativeChatSessionOptionDescriptors. */
  legacyInventory?: readonly CatalogModel[]
  record: NativeChatSessionOptionRecord
  mode: NativeChatSessionOptionMode
  modelLabel: string
  /** Require producers to name their lane; defaulting could silently inherit the other transport’s rendering. */
  liveTransport: NativeChatLiveOptionTransport
}): SessionOptionDescriptor[] {
  const { catalog, models, record } = args
  const trackedModelId = typeof record.model?.value === 'string' ? record.model.value : null
  const defaultModelId = cliDefaultModelId(catalog, models, trackedModelId)
  const effectiveModelId = trackedModelId ?? defaultModelId
  const model = models.find((candidate) => candidate.id === effectiveModelId)
  const values = trackedModelId
    ? (record.valuesByModel[trackedModelId] ?? {})
    : (record.valuesWithoutModel ?? {})
  return nativeChatSessionOptionDescriptors({
    ...args,
    agent: record.agent,
    model: {
      currentId: effectiveModelId,
      valueSource: record.model?.source ?? (defaultModelId ? 'default' : 'unknown'),
      tracked: record.model
    },
    controls: effectiveModelId
      ? (model?.options ?? [])
      : models.length === 0
        ? nativeChatListlessModellessOptions(catalog)
        : // Only held values show, so a launch without an effort gets no empty Effort row.
          nativeChatOptionsWithoutModel(catalog).filter(
            (option) => values[option.id] !== undefined
          ),
    values,
    modelIsCliDefault: effectiveModelId === defaultModelId
  })
}
