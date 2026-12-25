import type { AgentType } from '../../../agent-status/contracts/agent-status-types'
import { baseModelId } from '../../../agent-session/options/model-catalog/model-id-label'
import type {
  CatalogMidSessionApply,
  CatalogModel,
  AgentSessionOptionCatalog
} from '../../../agent-session/options/catalog-providers/agent-session-option-catalog-types'
import type { SessionOptionValue, SessionOptionValueSource } from '../native-chat-session-options'

export type TrackedNativeChatSessionOption = {
  value: SessionOptionValue
  source: Exclude<SessionOptionValueSource, 'unknown'>
}

export type NativeChatSessionOptionRecord = {
  agent: AgentType
  model?: TrackedNativeChatSessionOption
  valuesByModel: Record<string, Record<string, TrackedNativeChatSessionOption>>
  /** Values the session runs while its model is unknown; tracked-option lookups use it while model is unset, and the first model report adopts them. */
  valuesWithoutModel?: Record<string, TrackedNativeChatSessionOption>
}

export function createNativeChatSessionOptionRecord(
  agent: AgentType
): NativeChatSessionOptionRecord {
  return { agent, valuesByModel: {} }
}

export function cloneNativeChatSessionOptionRecord(
  record: NativeChatSessionOptionRecord
): NativeChatSessionOptionRecord {
  return {
    agent: record.agent,
    ...(record.model ? { model: { ...record.model } } : {}),
    valuesByModel: Object.fromEntries(
      Object.entries(record.valuesByModel).map(([modelId, values]) => [
        modelId,
        cloneTrackedValues(values)
      ])
    ),
    ...(record.valuesWithoutModel
      ? { valuesWithoutModel: cloneTrackedValues(record.valuesWithoutModel) }
      : {})
  }
}

function cloneTrackedValues(
  values: Record<string, TrackedNativeChatSessionOption>
): Record<string, TrackedNativeChatSessionOption> {
  return Object.fromEntries(Object.entries(values).map(([id, tracked]) => [id, { ...tracked }]))
}

export function isFlipOnlyMidSession(
  midSession: CatalogMidSessionApply | undefined
): midSession is Extract<CatalogMidSessionApply, { kind: 'toggle-command' }> {
  return midSession?.kind === 'toggle-command'
}

export function getTrackedSessionOption(
  record: NativeChatSessionOptionRecord,
  optionId: string
): TrackedNativeChatSessionOption | undefined {
  if (!record.model) {
    return record.valuesWithoutModel?.[optionId]
  }
  const modelId = typeof record.model.value === 'string' ? record.model.value : null
  return modelId ? record.valuesByModel[modelId]?.[optionId] : undefined
}

export function clearTrackedSessionOption(
  record: NativeChatSessionOptionRecord,
  optionId: string
): void {
  if (!record.model) {
    if (record.valuesWithoutModel) {
      delete record.valuesWithoutModel[optionId]
    }
    return
  }
  const modelId = typeof record.model.value === 'string' ? record.model.value : null
  if (!modelId) {
    return
  }
  const current = record.valuesByModel[modelId]
  if (!current || !(optionId in current)) {
    return
  }
  const next = { ...current }
  delete next[optionId]
  if (Object.keys(next).length === 0) {
    delete record.valuesByModel[modelId]
  } else {
    record.valuesByModel[modelId] = next
  }
}

export function clearNativeChatSessionModel(record: NativeChatSessionOptionRecord): void {
  const modelId = typeof record.model?.value === 'string' ? record.model.value : null
  record.model = undefined
  delete record.valuesWithoutModel
  if (modelId) {
    delete record.valuesByModel[modelId]
  }
}

export function setTrackedSessionOption(
  record: NativeChatSessionOptionRecord,
  optionId: string,
  value: SessionOptionValue,
  source: TrackedNativeChatSessionOption['source']
): string | null {
  if (optionId === 'model') {
    record.model = { value, source }
    delete record.valuesWithoutModel
    return typeof value === 'string' ? value : null
  }
  const modelId = typeof record.model?.value === 'string' ? record.model.value : null
  if (!modelId) {
    record.valuesWithoutModel = { ...record.valuesWithoutModel, [optionId]: { value, source } }
    return null
  }
  record.valuesByModel[modelId] = {
    ...record.valuesByModel[modelId],
    [optionId]: { value, source }
  }
  return modelId
}

export function flattenNativeChatSessionOptionRecord(
  record: NativeChatSessionOptionRecord,
  modelId: string
): Record<string, SessionOptionValue> {
  return {
    model: modelId,
    ...Object.fromEntries(
      Object.entries(record.valuesByModel[modelId] ?? {}).map(([id, tracked]) => [
        id,
        tracked.value
      ])
    )
  }
}

export function applyNativeChatReportedSessionOptions(
  record: NativeChatSessionOptionRecord,
  values: Record<string, SessionOptionValue>,
  /** Provider-confirmed ids; omitted means all values are read-back reports. */
  confirmed?: readonly string[]
): boolean {
  const sourceFor = (id: string): TrackedNativeChatSessionOption['source'] =>
    confirmed === undefined || confirmed.includes(id) ? 'reported' : 'dispatched'
  // A report without a model (an effort change) applies to the session's current model,
  // or to the model-less slot while the catalog exposes no model row.
  if (typeof values.model !== 'string') {
    const tracked = record.model?.value
    if (typeof tracked === 'string' && tracked) {
      return applyReportedModelValues(record, tracked, values, sourceFor)
    }
    const slot = { ...record.valuesWithoutModel }
    let changed = false
    for (const [id, value] of Object.entries(values)) {
      const current = slot[id]
      if (current?.value !== value || current.source !== sourceFor(id)) {
        changed = true
      }
      slot[id] = { value, source: sourceFor(id) }
    }
    if (Object.keys(slot).length > 0) {
      record.valuesWithoutModel = slot
    }
    return changed
  }
  const modelId = values.model
  if (!modelId) {
    return false
  }
  const modelChanged = record.model?.value !== modelId
  const changed = modelChanged || record.model?.source !== sourceFor('model')
  record.model = { value: modelId, source: sourceFor('model') }
  if (modelChanged) {
    record.valuesByModel[modelId] = {}
  }
  const { model: _model, ...modelValues } = values
  return applyReportedModelValues(record, modelId, modelValues, sourceFor) || changed
}

function applyReportedModelValues(
  record: NativeChatSessionOptionRecord,
  modelId: string,
  values: Record<string, SessionOptionValue>,
  sourceFor: (id: string) => TrackedNativeChatSessionOption['source']
): boolean {
  const modelValues = { ...record.valuesByModel[modelId] }
  let changed = false
  for (const [id, value] of Object.entries(values)) {
    const current = modelValues[id]
    if (current?.value !== value || current.source !== sourceFor(id)) {
      changed = true
    }
    modelValues[id] = { value, source: sourceFor(id) }
  }
  record.valuesByModel[modelId] = modelValues
  return changed
}

function routeSuffixes(id: string): string[] {
  const suffixes: string[] = []
  let slash = id.indexOf('/')
  while (slash !== -1 && slash + 1 < id.length) {
    suffixes.push(id.slice(slash + 1))
    slash = id.indexOf('/', slash + 1)
  }
  return suffixes
}

const RELEASE_DATE_SUFFIX = /-\d{8}$/
const isBedrockArn = (id: string): boolean => /^arn:/i.test(id)

function matchesUndatedOrExact(candidateBase: string, reportedBase: string): boolean {
  return (
    candidateBase === reportedBase ||
    (!RELEASE_DATE_SUFFIX.test(candidateBase) &&
      reportedBase.replace(RELEASE_DATE_SUFFIX, '') === candidateBase)
  )
}

function matchesResolvedOrUndated(candidateBase: string, reportedBase: string): boolean {
  return (
    matchesUndatedOrExact(candidateBase, reportedBase) ||
    matchesUndatedOrExact(reportedBase, candidateBase)
  )
}

/** True when a bare hook report (e.g. claude-sonnet-5-5) matches an already-selected provider route. */
function selectedRouteMatchesBareReport(selected: CatalogModel, reported: string): boolean {
  if (!selected.id.includes('/') || isBedrockArn(selected.id) || isBedrockArn(reported)) {
    return false
  }
  const reportedLower = reported.toLowerCase()
  const reportedBase = baseModelId(reported)
  if (selected.resolvedModel) {
    const resolvedLower = selected.resolvedModel.trim().toLowerCase()
    const resolvedBase = baseModelId(selected.resolvedModel)
    return (
      resolvedLower === reportedLower ||
      matchesResolvedOrUndated(resolvedBase, reportedBase) ||
      routeSuffixes(resolvedLower).includes(reportedLower) ||
      routeSuffixes(resolvedBase).some((suffix) => matchesResolvedOrUndated(suffix, reportedBase))
    )
  }
  const idLower = selected.id.toLowerCase()
  const idBase = baseModelId(selected.id)
  return (
    routeSuffixes(idLower).includes(reportedLower) ||
    routeSuffixes(idBase).some((suffix) => matchesUndatedOrExact(suffix, reportedBase))
  )
}

/** Match reported model by exact id, label, then longest contained id; retain raw reports for unseeded catalogs and explicit provider routes when requested. */
export function matchNativeChatCatalogModelId(
  catalog: AgentSessionOptionCatalog,
  reported: string,
  options?: { allowUnlisted?: boolean; allowUnlistedRoute?: boolean; selectedId?: string | null }
): string | null {
  const trimmed = reported.trim()
  const normalized = trimmed.toLowerCase()
  if (!normalized) {
    return null
  }
  // OMP seeds no models; its reported provider/id is already the exact reusable CLI selector.
  if (catalog.models.length === 0) {
    return trimmed
  }
  const exactCase = catalog.models.find((model) => model.id === trimmed)
  const exactFold =
    exactCase ?? catalog.models.find((model) => model.id.toLowerCase() === normalized)
  const isArn = isBedrockArn(trimmed)
  const isExplicitRoute = trimmed.includes('/') && !isArn
  // An explicit provider route in the report always wins over any prior selection.
  if (isExplicitRoute && exactFold) {
    return exactFold.id
  }
  // Preserve an already-selected provider route (listed or unlisted/pre-discovery) when the hook reports only its bare upstream model id.
  if (!isExplicitRoute && !isArn && options?.selectedId) {
    const selected = catalog.models.find((model) => model.id === options.selectedId) ?? {
      id: options.selectedId,
      label: options.selectedId,
      options: []
    }
    if (selectedRouteMatchesBareReport(selected, trimmed)) {
      return selected.id
    }
  }
  if (exactFold) {
    return exactFold.id
  }
  const labelMatches = catalog.models.filter((model) => model.label.toLowerCase() === normalized)
  if (labelMatches.length === 1) {
    return labelMatches[0].id
  }
  if (
    (options?.allowUnlisted || (options?.allowUnlistedRoute && isExplicitRoute)) &&
    !/\s/.test(trimmed)
  ) {
    return trimmed
  }
  let containingId: string | null = null
  for (const model of catalog.models) {
    if (
      (containingId === null || model.id.length > containingId.length) &&
      normalized.includes(model.id.toLowerCase())
    ) {
      containingId = model.id
    }
  }
  return containingId
}
