import { getAgentSessionOptionCatalog } from '../../../agent-session/options/agent-session-option-catalog'
import type {
  AgentSessionOptionCatalog,
  CatalogModel
} from '../../../agent-session/options/catalog-providers/agent-session-option-catalog-types'
import { listedModelDescribing } from '../../../agent-session/options/model-catalog/structured-agent-session-listed-model'
import type { AgentType } from '../../../agent-status/contracts/agent-status-types'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface,
  SessionOptionValue,
  SessionOptionValueSource
} from '../native-chat-session-options'
import { recordNativeChatSessionOptionCommand } from './native-chat-session-option-commands'
import {
  applyNativeChatReportedSessionOptions,
  clearNativeChatSessionModel,
  createNativeChatSessionOptionRecord,
  setTrackedSessionOption,
  type NativeChatSessionOptionRecord
} from './native-chat-session-option-state'
import {
  readNativeChatSessionOptionCache,
  writeNativeChatSessionOptionCache
} from './native-chat-session-option-cache'
import { createSessionOptionAppliers } from './native-chat-session-option-apply'
import {
  buildNativeChatSessionOptionSnapshot,
  withTrackedNativeChatModel,
  type NativeChatSessionOptionMode
} from './native-chat-session-option-snapshot'
import {
  adoptNativeChatValuesWithoutModel,
  nativeChatListlessModellessOptions
} from './native-chat-session-option-values-without-model'
import { fillNativeChatLaunchSessionOptionGaps } from './native-chat-session-option-launch-fill'
import type { NativeChatSessionOptionDispatchCommand } from './native-chat-session-option-dispatch'

type PersistSelection = (args: {
  modelId: string
  optionId: string
  value: SessionOptionValue
  /** False leaves the model scoping this value only, never a persisted launch flag. */
  adoptModelAsLaunchDefault: boolean
}) => Promise<void> | void

export type NativeChatPtySessionOptionsSurface = SessionOptionsSurface & {
  recordOutgoingCommand(command: string): void
  /** Fills what the chat holds no value for with the options Orca launched its agent with. */
  fillAppliedSessionOptions(values: Readonly<Record<string, SessionOptionValue>>): void
  /** Applies what the running agent reports. `forNewModel` holds values that are not news on their
   *  own (an unchanged effort) but describe a model the session switches to. */
  reportSessionOptions(
    values: Record<string, SessionOptionValue>,
    forNewModel?: Record<string, SessionOptionValue>,
    /** Ids only sent, not read back from the agent; they stay unconfirmed. */
    unconfirmed?: readonly string[]
  ): void
  replaceModels(models: CatalogModel[]): void
  /** The context window the host's model listing states for `modelId`, or null. */
  contextWindowTokens(modelId: string): number | null
}

export type CreateNativeChatPtySessionOptionsArgs = {
  agent: AgentType
  scopeKey: string
  fallbackScopeKey?: string
  initialModels?: readonly CatalogModel[]
  mode: NativeChatSessionOptionMode
  /** The model row's name in the reader's language. */
  modelLabel: string
  canSwitchOmpModel?: boolean
  dispatchCommand: NativeChatSessionOptionDispatchCommand
  onAgentPicker?: () => void
  demandModelCatalog?: () => void
  persistSelection?: PersistSelection
  onDraftValuesChanged?: (values: Record<string, SessionOptionValue>) => void
}

export function createNativeChatPtySessionOptions(
  args: CreateNativeChatPtySessionOptionsArgs
): NativeChatPtySessionOptionsSurface | null {
  const baseCatalog = getAgentSessionOptionCatalog(args.agent)
  if (!baseCatalog) {
    return null
  }
  const catalog =
    args.agent === 'omp' && args.mode === 'live' && !args.canSwitchOmpModel
      ? { ...baseCatalog, modelApply: { ...baseCatalog.modelApply, midSession: undefined } }
      : baseCatalog
  let models = [...(args.initialModels ?? catalog.models)]
  // Cached enrichment contains probe results, so its default is authoritative rather than a seed guess.
  let modelsAreDiscovered = args.initialModels !== undefined
  let record =
    readNativeChatSessionOptionCache(args.scopeKey, args.fallbackScopeKey) ??
    createNativeChatSessionOptionRecord(args.agent)
  if (record.agent !== args.agent) {
    record = createNativeChatSessionOptionRecord(args.agent)
  }

  const activeModels = (): readonly CatalogModel[] =>
    withTrackedNativeChatModel(
      catalog,
      models,
      record,
      (modelId) => listedModelDescribing(models, undefined, modelId)?.options
    )
  let snapshot = buildNativeChatSessionOptionSnapshot({
    catalog,
    models: activeModels(),
    legacyInventory: models,
    record,
    mode: args.mode,
    modelLabel: args.modelLabel,
    liveTransport: 'catalog'
  })
  const listeners = new Set<(value: SessionOptionDescriptor[]) => void>()

  const publish = (): SessionOptionDescriptor[] => {
    writeNativeChatSessionOptionCache(args.scopeKey, record)
    snapshot = buildNativeChatSessionOptionSnapshot({
      catalog,
      models: activeModels(),
      legacyInventory: models,
      record,
      mode: args.mode,
      modelLabel: args.modelLabel,
      liveTransport: 'catalog'
    })
    for (const listener of listeners) {
      listener(snapshot)
    }
    return snapshot
  }

  const clearModelTruth = (): void => {
    clearNativeChatSessionModel(record)
  }

  const setTrackedValue = (
    optionId: string,
    value: SessionOptionValue,
    source: 'applied' | 'dispatched'
  ): string | null => setTrackedSessionOption(record, optionId, value, source)

  /** Persist only listed, selected or discovered ids; authoritative omissions prove retirement. Recheck after awaits to avoid fatal -m flags. */
  const modelIsAdoptableAsLaunchDefault = (modelId: string): boolean => {
    const listedIn = (list: readonly CatalogModel[]): boolean =>
      list.some((model) => model.id === modelId)
    if (!listedIn(models) && !listedIn(catalog.models)) {
      return false
    }
    return modelsAreDiscovered
      ? !catalog.discoveredModelsAreAuthoritative || listedIn(models)
      : record.model !== undefined
  }

  const persist = (modelId: string | null, optionId: string, value: SessionOptionValue): void => {
    if (modelId) {
      void args.persistSelection?.({
        modelId,
        optionId,
        value,
        adoptModelAsLaunchDefault: modelIsAdoptableAsLaunchDefault(modelId)
      })
    }
  }

  const appliers = createSessionOptionAppliers({
    mode: args.mode,
    catalog,
    getModels: activeModels,
    getRecord: () => record,
    dispatchCommand: args.dispatchCommand,
    onAgentPicker: args.onAgentPicker,
    persist,
    onDraftValuesChanged: args.onDraftValuesChanged,
    publish,
    clearModelTruth,
    setTrackedValue
  })

  const pendingOptions = new Map<string, number>()

  return {
    ...(args.demandModelCatalog ? { demandModelCatalog: args.demandModelCatalog } : {}),
    getSnapshot: () => snapshot,
    setOption: async (id, value) => {
      pendingOptions.set(id, (pendingOptions.get(id) ?? 0) + 1)
      try {
        return await appliers.setOption(id, value)
      } finally {
        const next = (pendingOptions.get(id) ?? 1) - 1
        if (next <= 0) {
          pendingOptions.delete(id)
        } else {
          pendingOptions.set(id, next)
        }
      }
    },
    invokeAction: appliers.invokeAction,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    recordOutgoingCommand: (command) => {
      const result = recordNativeChatSessionOptionCommand({
        catalog,
        models: activeModels(),
        record,
        command,
        persist
      })
      if (result.changed) {
        publish()
      }
      if (result.opensAgentPicker) {
        args.onAgentPicker?.()
      }
    },
    fillAppliedSessionOptions: (values) => {
      const filled = fillNativeChatLaunchSessionOptionGaps(record, catalog, values, () => {
        adoptOfferedValuesWithoutModel(record, activeModels(), record.model?.value, catalog)
      })
      if (filled) {
        publish()
      }
    },
    reportSessionOptions: (values, forNewModel, unconfirmed) => {
      const targetModel = typeof values.model === 'string' ? values.model : record.model?.value
      const reported = {
        ...carriedValues(record, values, forNewModel, pendingOptions),
        ...values
      }
      const offered = offeredValues(activeModels(), targetModel, reported, catalog)
      const confirmed = unconfirmed?.length
        ? Object.keys(offered).filter((id) => !unconfirmed.includes(id))
        : undefined
      const changed = applyNativeChatReportedSessionOptions(record, offered, confirmed)
      if (
        adoptOfferedValuesWithoutModel(record, activeModels(), offered.model, catalog) ||
        changed
      ) {
        publish()
      }
    },
    replaceModels: (nextModels) => {
      models = [...nextModels]
      modelsAreDiscovered = true
      publish()
    },
    contextWindowTokens: (modelId) =>
      models.find((model) => model.id === modelId)?.contextWindowTokens ?? null
  }
}

/** Known values describe the reported model where the session switches to it, or where it already
 *  runs it (a chip pick just confirmed) without a value the user chose. */
function carriedValues(
  record: NativeChatSessionOptionRecord,
  values: Record<string, SessionOptionValue>,
  forNewModel: Record<string, SessionOptionValue> | undefined,
  pendingOptions: ReadonlyMap<string, number>
): Record<string, SessionOptionValue> {
  const targetModel = typeof values.model === 'string' ? values.model : record.model?.value
  if (!forNewModel || typeof targetModel !== 'string' || !targetModel) {
    return {}
  }
  const switches = typeof values.model === 'string' && values.model !== record.model?.value
  const tracked = record.valuesByModel[targetModel]
  return Object.fromEntries(
    Object.entries(forNewModel).filter(
      ([id]) => switches || (!pendingOptions.has(id) && !isUserChoice(tracked?.[id]?.source))
    )
  )
}

function isUserChoice(source: SessionOptionValueSource | undefined): boolean {
  return source === 'applied' || source === 'dispatched'
}

function adoptOfferedValuesWithoutModel(
  record: NativeChatSessionOptionRecord,
  models: readonly CatalogModel[],
  modelId: SessionOptionValue | undefined,
  catalog: AgentSessionOptionCatalog
): boolean {
  const slot = record.valuesWithoutModel
  if (!slot || typeof modelId !== 'string' || !modelId) {
    return false
  }
  const slotValues = Object.fromEntries(Object.entries(slot).map(([id, { value }]) => [id, value]))
  const offeredIds = Object.keys(offeredValues(models, modelId, slotValues, catalog))
  return adoptNativeChatValuesWithoutModel(record, modelId, offeredIds)
}

/** Keeps the reported values the receiving model offers; a hook can name a model the user already
 *  switched away from, so values are checked against the model they land on. */
function offeredValues(
  models: readonly CatalogModel[],
  modelId: SessionOptionValue | undefined,
  values: Record<string, SessionOptionValue>,
  catalog: AgentSessionOptionCatalog
): Record<string, SessionOptionValue> {
  const options =
    models.find((model) => model.id === modelId)?.options ??
    nativeChatListlessModellessOptions(catalog)
  return Object.fromEntries(
    Object.entries(values).filter(([id, value]) => {
      if (id === 'model') {
        return true
      }
      const kind = options.find((option) => option.id === id)?.kind
      return kind?.type === 'select'
        ? kind.choices.some((choice) => choice.value === value)
        : kind?.type === 'boolean' && typeof value === 'boolean'
    })
  )
}
