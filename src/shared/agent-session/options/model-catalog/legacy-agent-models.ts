import { optionCatalogAgent } from '../option-catalog-agent'

type ListedModel = { id: string; resolvedModel?: string | null; isDefault?: boolean }

const VERSIONED_MODEL_ID = /^([a-z]+)-(\d+(?:\.\d+)*)(?:-([a-z][a-z0-9-]*))?$/
const CLAUDE_ALIAS_ID = /^([a-z]+)(\[1m\])?$/
const CLAUDE_VERSIONED_ID = /^claude-([a-z]+)-(\d[\d-]*)(\[1m\])?$/

type VersionedModelId = { prefix: string; version: number[]; family: string }

function versionedModelId(id: string): VersionedModelId | null {
  const match = VERSIONED_MODEL_ID.exec(id)
  return match
    ? { prefix: match[1], version: match[2].split('.').map(Number), family: match[3] ?? '' }
    : null
}

function compareVersions(left: readonly number[], right: readonly number[]): number {
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference !== 0) {
      return difference
    }
  }
  return 0
}

// Superseded within its family (6-sol by 6.1-sol), or from an older major line than the newest listed,
// and no newer than the oldest model kept (6.1-sol stays beside 6-luna even with 6.2-sol listed).
// Why linear passes: native chat reclassifies on every streamed render.
function supersededCodexModels(models: readonly ListedModel[]): (model: ListedModel) => ModelClass {
  const parsed = new Map<string, VersionedModelId>()
  const newestInFamily = new Map<string, number[]>()
  const newestMajor = new Map<string, number>()
  for (const { id } of models) {
    const own = versionedModelId(id)
    if (!own) {
      continue
    }
    parsed.set(id, own)
    const family = `${own.prefix}\0${own.family}`
    const newest = newestInFamily.get(family)
    if (!newest || compareVersions(own.version, newest) > 0) {
      newestInFamily.set(family, own.version)
    }
    newestMajor.set(own.prefix, Math.max(newestMajor.get(own.prefix) ?? 0, own.version[0]))
  }
  const superseded = (own: VersionedModelId): boolean =>
    compareVersions(newestInFamily.get(`${own.prefix}\0${own.family}`) ?? [], own.version) > 0 ||
    (newestMajor.get(own.prefix) ?? 0) > own.version[0]
  const oldestKept = new Map<string, number[]>()
  for (const own of parsed.values()) {
    const oldest = oldestKept.get(own.prefix)
    if (!superseded(own) && (!oldest || compareVersions(own.version, oldest) < 0)) {
      oldestKept.set(own.prefix, own.version)
    }
  }
  return ({ id }) => {
    const own = parsed.get(id)
    return own &&
      superseded(own) &&
      compareVersions(own.version, oldestKept.get(own.prefix) ?? []) <= 0
      ? 'legacy'
      : null
  }
}

// Hidden only when the row names the versioned model it runs and is that family's short name
// (opus → claude-opus-5-5). Other covered names (opusplan) and rows a saved list or older host
// lists without that proof (opus beside claude-opus-5-5) only fold.
function coveredClaudeAliases(models: readonly ListedModel[]): (model: ListedModel) => ModelClass {
  const selfResolved = new Set<string>()
  const versionedFamilies = new Set<string>()
  for (const row of models) {
    if (row.resolvedModel === row.id) {
      selfResolved.add(row.id)
    }
    const family = claudeVersionedFamily(row.id)
    if (family) {
      versionedFamilies.add(family)
    }
  }
  return (model) => {
    // Provider-routed models (e.g. provider-a/claude-sonnet-5-5) are explicit choices, not legacy aliases.
    if (model.id.includes('/')) {
      return null
    }
    const alias = CLAUDE_ALIAS_ID.exec(model.id)
    const family = alias ? `${alias[1]}${alias[2] ?? ''}` : null
    const resolved = model.resolvedModel
    if (resolved && resolved !== model.id) {
      if (!selfResolved.has(resolved)) {
        return null
      }
      return family && claudeVersionedFamily(resolved) === family ? 'hidden' : 'legacy'
    }
    return family && versionedFamilies.has(family) ? 'legacy' : null
  }
}

function claudeVersionedFamily(id: string): string | null {
  const versioned = CLAUDE_VERSIONED_ID.exec(id)
  return versioned ? `${versioned[1]}${versioned[3] ?? ''}` : null
}

// Superseded versioned Claude ids: only the highest version of each family stays listed
// (claude-opus-4-8 by claude-opus-5-5). A [1m] row is the same model, so it is compared with its
// base family: claude-opus-5-5[1m] stays, claude-opus-4-6[1m] folds.
function supersededClaudeModels(
  models: readonly ListedModel[]
): (model: ListedModel) => ModelClass {
  const parsed = new Map<string, { family: string; version: number[] }>()
  const newestInFamily = new Map<string, number[]>()
  for (const { id } of models) {
    const match = CLAUDE_VERSIONED_ID.exec(id)
    if (!match) {
      continue
    }
    const own = { family: match[1], version: match[2].split('-').map(Number) }
    parsed.set(id, own)
    const newest = newestInFamily.get(own.family)
    if (!newest || compareVersions(own.version, newest) > 0) {
      newestInFamily.set(own.family, own.version)
    }
  }
  return ({ id }) => {
    const own = parsed.get(id)
    return own && compareVersions(newestInFamily.get(own.family) ?? [], own.version) > 0
      ? 'legacy'
      : null
  }
}

type ModelClass = 'legacy' | 'hidden' | null

/** Rows pickers fold under More models, and rows they list only while one is the current choice. */
export type AgentModelClasses = { legacy: ReadonlySet<string>; hidden: ReadonlySet<string> }

const NONE: AgentModelClasses = { legacy: new Set(), hidden: new Set() }
// Why weak and per list: native chat reclassifies on every streamed render; catalogs are replaced, never mutated.
const classified = new WeakMap<readonly ListedModel[], Map<string, AgentModelClasses>>()

/** The default and unrecognized ids are never folded or hidden. */
export function classifyAgentModels(
  agent: string,
  models: readonly ListedModel[]
): AgentModelClasses {
  const catalogAgent = optionCatalogAgent(agent)
  if ((catalogAgent !== 'claude' && catalogAgent !== 'codex') || models.length === 0) {
    return NONE
  }
  const byAgent = classified.get(models) ?? new Map<string, AgentModelClasses>()
  const cached = byAgent.get(catalogAgent)
  if (cached) {
    return cached
  }
  // Claude folds three ways: covered aliases, superseded versioned Claude families, and the
  // superseded gpt-* ids a gateway-backed Claude catalog lists (only those: other providers'
  // ids keep their place); hidden beats legacy.
  const classifiers =
    catalogAgent === 'claude'
      ? [
          coveredClaudeAliases(models),
          supersededClaudeModels(models),
          supersededCodexModels(models.filter(({ id }) => id.startsWith('gpt-')))
        ]
      : [supersededCodexModels(models)]
  const classOf = (model: ListedModel): ModelClass => {
    const classes = classifiers.map((classify) => classify(model))
    return classes.includes('hidden') ? 'hidden' : classes.includes('legacy') ? 'legacy' : null
  }
  const classes = { legacy: new Set<string>(), hidden: new Set<string>() }
  for (const model of models) {
    const modelClass = model.isDefault ? null : classOf(model)
    if (modelClass) {
      classes[modelClass].add(model.id)
    }
  }
  byAgent.set(catalogAgent, classes)
  classified.set(models, byAgent)
  return classes
}

type PickerModelInput = ({ id: string; value?: undefined } | { value: string; id?: undefined }) & {
  resolvedModel?: string | null
  isDefault?: boolean
  legacy?: boolean
  isLegacy?: boolean
  hidden?: boolean
}

export type ModelPickerRow<T> = T & { legacy?: boolean }

export type ModelPickerSections<T> = {
  rows: ModelPickerRow<T>[]
  legacy: { rows: ModelPickerRow<T>[]; count: number } | null
}

function pickerModelId(model: PickerModelInput): string {
  return model.id ?? model.value
}

function isListedModelArray(models: readonly PickerModelInput[]): models is readonly ListedModel[] {
  return models.length === 0 || models[0].id !== undefined
}

/**
 * Shared model-picker partition: hides covered aliases unless current or searched, folds legacy
 * models while browsing, and orders legacy models last with `legacy: true` when searching.
 */
export function modelPickerSections<T extends PickerModelInput>({
  agent,
  models,
  current,
  query,
  expanded = false
}: {
  agent?: string
  models: readonly T[]
  current?: string | readonly (string | undefined)[]
  query?: string
  expanded?: boolean
}): ModelPickerSections<T> {
  const classes =
    agent !== undefined
      ? classifyAgentModels(
          agent,
          isListedModelArray(models)
            ? models
            : models.map((model) => ({
                id: pickerModelId(model),
                resolvedModel: model.resolvedModel,
                isDefault: model.isDefault
              }))
        )
      : null
  const isCurrent = (id: string): boolean =>
    Array.isArray(current) ? current.includes(id) : current !== undefined && id === current
  const searching = Boolean(query?.trim())
  const keepLegacyRows = searching || expanded
  const currentRows: ModelPickerRow<T>[] = []
  const legacyRows: ModelPickerRow<T>[] = []
  let legacyCount = 0
  for (const model of models) {
    const id = pickerModelId(model)
    const isHidden = classes ? classes.hidden.has(id) : Boolean(model.hidden)
    if (isHidden && !searching && !isCurrent(id)) {
      continue
    }
    const isLegacy = classes ? classes.legacy.has(id) : Boolean(model.legacy || model.isLegacy)
    if (isLegacy) {
      legacyCount += 1
      if (keepLegacyRows) {
        legacyRows.push(model.legacy === true ? model : { ...model, legacy: true as const })
      }
    } else {
      currentRows.push(model)
    }
  }
  if (searching) {
    return { rows: [...currentRows, ...legacyRows], legacy: null }
  }
  return {
    rows: currentRows,
    legacy: legacyCount > 0 ? { rows: legacyRows, count: legacyCount } : null
  }
}
