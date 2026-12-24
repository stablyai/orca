import { groupedBy } from '../../../collections/grouped-by'
import { optionCatalogAgent } from '../option-catalog-agent'

type ListedModel = {
  id: string
  resolvedModel?: string | null
  isDefault?: boolean
  runningOnly?: true
}

const VERSIONED_MODEL_ID = /^([a-z]+)-(\d+(?:\.\d+)*)(?:-([a-z][a-z0-9-]*))?$/
const CLAUDE_ALIAS_ID = /^([a-z]+)(\[1m\])?$/
const CLAUDE_VERSIONED_ID = /^claude-([a-z]+)-\d[\d-]*(\[1m\])?$/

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

const familyFirst = (id: string) =>
  id.replace(/^claude-(\d+(?:-\d+)?)-([a-z]+)(?=-\d{8}|\[|$)/, 'claude-$2-$1')

// Hidden only when the row names the versioned model it runs and is that family's short name
// (opus → claude-opus-5-5). Other covered names (opusplan) and rows a saved list or older host
// lists without that proof (opus beside claude-opus-5-5) only fold.
function classifyClaudeModels(models: readonly ListedModel[]): (model: ListedModel) => ModelClass {
  const selfResolved = new Set<string>()
  const newestInFamily = new Map<string, number[]>()
  const versions = new Map<string, { family: string; version: number[] }>()
  for (const row of models) {
    if (row.resolvedModel === row.id) {
      selfResolved.add(row.id)
    }
    const resolved = row.resolvedModel || row.id
    const direct = row.id === resolved || row.id === `${resolved}[1m]`
    const id = familyFirst(row.id)
    const release = /^claude-[a-z]+-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:\[1m\])?$/.exec(id)
    const family = direct && release && claudeVersionedFamily(id)
    if (family) {
      const version = [Number(release[1]), Number(release[2] ?? 0)]
      versions.set(row.id, { family, version })
      const newest = newestInFamily.get(family)
      if (!newest || compareVersions(version, newest) > 0) {
        newestInFamily.set(family, version)
      }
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
    const own = versions.get(model.id)
    if (own) {
      const newest = newestInFamily.get(own.family) ?? []
      return compareVersions(newest, own.version) > 0 ? 'legacy' : null
    }
    if (resolved && resolved !== model.id) {
      if (!selfResolved.has(resolved)) {
        return null
      }
      return family && claudeVersionedFamily(resolved) === family ? 'hidden' : 'legacy'
    }
    return family && newestInFamily.has(family) ? 'legacy' : null
  }
}

export function claudeVersionedFamily(id: string): string | null {
  const versioned = CLAUDE_VERSIONED_ID.exec(id)
  return versioned ? `${versioned[1]}${versioned[2] ?? ''}` : null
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
  const listed = models.filter((model) => !model.runningOnly)
  const classOf =
    catalogAgent === 'claude' ? classifyClaudeModels(listed) : supersededCodexModels(listed)
  const classes = { legacy: new Set<string>(), hidden: new Set<string>() }
  for (const model of listed) {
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
 * models while browsing, and orders legacy models last with `legacy: true` when searching. While
 * browsing with a listed pin, the pins are the rows and every other model folds.
 */
export function modelPickerSections<T extends PickerModelInput>({
  agent,
  models,
  current,
  query,
  expanded = false,
  pinned
}: {
  agent?: string
  models: readonly T[]
  current?: string | readonly (string | undefined)[]
  query?: string
  expanded?: boolean
  pinned?: readonly string[]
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
  const pinnedRows = new Map<string, ModelPickerRow<T>>()
  let legacyCount = 0
  for (const model of models) {
    const id = pickerModelId(model)
    const isHidden = classes ? classes.hidden.has(id) : Boolean(model.hidden)
    if (isHidden && !searching && !isCurrent(id) && !pinned?.includes(id)) {
      continue
    }
    const isLegacy = classes ? classes.legacy.has(id) : Boolean(model.legacy || model.isLegacy)
    if (!searching && pinned?.includes(id)) {
      pinnedRows.set(id, model)
    } else if (isLegacy) {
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
  const family = (row: T) => claudeVersionedFamily(familyFirst(pickerModelId(row)))
  let foldedRows = legacyRows
  if (legacyRows.length > 1 && legacyRows.some(family)) {
    const groups = groupedBy(legacyRows, family)
    const order = new Set([...currentRows.map(family).filter(Boolean), ...groups.keys()])
    foldedRows = [...order].flatMap((key) => groups.get(key) ?? [])
  }
  if (pinned && pinnedRows.size > 0) {
    const count = currentRows.length + legacyCount
    return {
      rows: [...new Set(pinned)].flatMap((id) => pinnedRows.get(id) ?? []),
      legacy: count > 0 ? { rows: expanded ? [...currentRows, ...foldedRows] : [], count } : null
    }
  }
  return {
    rows: currentRows,
    legacy: legacyCount > 0 ? { rows: foldedRows, count: legacyCount } : null
  }
}

/** Whether browsing folds the current model away, so a picker opens with the fold expanded. */
export function isCurrentModelFolded<T extends PickerModelInput>(
  models: readonly T[],
  current: string | undefined,
  pinned?: readonly string[]
): boolean {
  const { legacy } = modelPickerSections({ models, current, pinned, expanded: true })
  return Boolean(legacy?.rows.some((row) => pickerModelId(row) === current))
}
