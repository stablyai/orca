import { claudeBackgroundArgs } from '../../../text-generation/launch/claude-background-run-isolation'
import { assertJsonTextStructureWithinLimits } from '../../../json-stream/json-text-structure-limit'
import { withoutTerminalEscapePrefix } from '../../../json-stream/terminal-escape-prefix'
import {
  baseModelId,
  hasWindowSuffix,
  labelFromModelId,
  unlistedModelLabel,
  withoutClaudeVendor,
  withoutWindowSuffix
} from './model-id-label'

// claude models starts chat; list_models over --print stream-json reads the picker without an API turn. Older CLIs return error with exit 0; keep seed models.
export const CLAUDE_MODEL_LIST_STDIN = `${JSON.stringify({
  type: 'control_request',
  request_id: 'orca-model-discovery',
  request: { subtype: 'list_models' }
})}\n`

// --print stream-json requires --verbose.
export function buildClaudeModelListArgs(
  strictMcp = true,
  userArgs: readonly string[] = []
): string[] {
  return [
    '-p',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    ...claudeBackgroundArgs(strictMcp, userArgs)
  ]
}

export const CLAUDE_MODEL_LIST_ARGS = buildClaudeModelListArgs()

/** A listed row keyed by the model it runs is named by that id, without its vendor or release date, like the CLI's own names (`Fable 5.1`). */
export function claudeListedModelLabel(modelId: string): string {
  return withoutClaudeVendor(labelFromModelId(modelId.replace(/-\d{8}(?=$|\[)/, '')))
}

/** A listed row is keyed by the versioned model it runs, unless its value only adds a window suffix
 *  (`[1m]`) to that model: the value keeps the window at launch. */
function claudeListedRowId(value: string, resolvedModel: string | null | undefined): string {
  return resolvedModel && baseModelId(resolvedModel) !== baseModelId(value) ? resolvedModel : value
}

/** The CLI names an alias `Opus 5.5` but a full id `Claude Opus 5.5`. Claude's lists sit under the Claude agent,
 *  so drop the vendor before a `<family> <version>` name only; a custom name (`Claude via Gateway`) stays whole. */
export function claudeCliModelLabel(displayName: string): string {
  return /^Claude [a-z]+ \d/i.test(displayName) ? withoutClaudeVendor(displayName) : displayName
}

/** An alias the CLI names like a listed row (`Opus 5.5` beside claude-opus-5-5) is named from its own id (`Opus`), disambiguating further if that label is also taken. */
function claudeAliasLabel(
  alias: string,
  label: string,
  listed: readonly { label: string }[]
): string {
  const taken = (candidate: string) => listed.some((row) => row.label === candidate)
  if (!taken(label)) {
    return label
  }
  const aliasLabel = claudeListedModelLabel(alias)
  if (!taken(aliasLabel)) {
    return aliasLabel
  }
  const qualified = `${aliasLabel} (${alias})`
  if (!taken(qualified)) {
    return qualified
  }
  if (!taken(alias)) {
    return alias
  }
  let suffix = 2
  while (taken(`${qualified} ${suffix}`)) {
    suffix += 1
  }
  return `${qualified} ${suffix}`
}

/** Aliases that run another model in plan mode, so they never stand in for the one the CLI says they resolve to. */
const PLAN_MODE_ALIASES: ReadonlySet<string> = new Set(['haiku', 'opusplan'])

export type ClaudeListingRow<T> = { entry: T; id: string; label: string; isDefault: boolean }

/** Rows for every Claude list_models parser: keyed by claudeListedRowId so a pick saves the id the CLI reports after a turn,
 *  then aliases no row is keyed by. The `default` entry marks the row it runs, window ignored, adding one only if none is listed. */
export function claudeListingRows<
  T extends { id: string; label: string; resolvedModel?: string | null }
>(entries: readonly T[]): ClaudeListingRow<T>[] {
  const choices = entries.filter((entry) => entry.id !== 'default')
  const customLabel = (id: string, label: string) =>
    label !== id &&
    label !== claudeListedModelLabel(id) &&
    (!hasWindowSuffix(id) || label !== claudeListedModelLabel(withoutWindowSuffix(id)))
  const labelledModels = new Set(
    choices
      .filter(
        ({ id, label, resolvedModel }) =>
          claudeListedRowId(id, resolvedModel) === id && customLabel(id, label)
      )
      .map(({ id, resolvedModel }) => resolvedModel || id)
  )
  // Settings that name both a model's row and its alias (`modelPicker.options`) get no third, id-named row.
  const labelledAliases = choices.filter(({ id, label, resolvedModel }) => {
    const runs = claudeListedRowId(id, resolvedModel)
    return (
      runs !== id &&
      !PLAN_MODE_ALIASES.has(id) &&
      !hasWindowSuffix(id) &&
      labelledModels.has(runs) &&
      customLabel(id, label) &&
      customLabel(runs, label)
    )
  })
  const aliasedModels = new Set(
    labelledAliases.map(({ id, resolvedModel }) => claudeListedRowId(id, resolvedModel))
  )
  const rows: ClaudeListingRow<T>[] = []
  for (const entry of choices) {
    const id = claudeListedRowId(entry.id, entry.resolvedModel)
    if (
      id !== 'default' &&
      (entry.id === id || !aliasedModels.has(id)) &&
      !rows.some((row) => row.id === id)
    ) {
      const label = id === entry.id ? entry.label : claudeListedModelLabel(id)
      rows.push({ entry, id, label, isDefault: false })
    }
  }
  // A window row named like a plain row or its own windowless model (`Opus 5.5`, which a chat may save or report)
  // leaves it that name and adds its window (`Opus 5.5 (1M context)`).
  const plainLabels = new Set(
    rows.filter((row) => !hasWindowSuffix(row.id)).map((row) => row.label)
  )
  for (const row of rows) {
    const plain = withoutWindowSuffix(row.id)
    if (
      hasWindowSuffix(row.id) &&
      (plainLabels.has(row.label) || unlistedModelLabel('claude', plain) === row.label)
    ) {
      row.label = `${row.label}${labelFromModelId(row.id.slice(plain.length))}`
    }
  }
  const addAliases = (aliases: readonly T[]) => {
    for (const entry of aliases) {
      if (!rows.some((row) => row.id === entry.id)) {
        // When the CLI displays the raw route, derive a name without taking another alias's explicit label.
        const raw = entry.label === entry.resolvedModel
        const label = raw ? claudeListedModelLabel(entry.id) : entry.label
        const reserved = raw
          ? [
              ...rows,
              ...choices.filter(
                ({ id, label, resolvedModel }) =>
                  id !== entry.id &&
                  label !== resolvedModel &&
                  claudeListedRowId(id, resolvedModel) !== id
              )
            ]
          : rows
        rows.push({
          entry,
          id: entry.id,
          label: claudeAliasLabel(entry.id, label, reserved),
          isDefault: false
        })
      }
    }
  }
  addAliases(labelledAliases)
  const defaultEntry = entries.find((entry) => entry.id === 'default')
  const defaultRuns = defaultEntry?.resolvedModel
  if (defaultEntry && defaultRuns && defaultRuns !== 'default') {
    const runs =
      rows.find((row) => row.id === defaultRuns) ??
      rows.find(
        (row) =>
          row.entry.resolvedModel === defaultRuns &&
          hasWindowSuffix(row.id) === hasWindowSuffix(defaultRuns)
      ) ??
      rows.find((row) => baseModelId(row.id) === baseModelId(defaultRuns))
    if (runs) {
      runs.isDefault = true
    } else {
      rows.push({
        entry: defaultEntry,
        id: defaultRuns,
        label: claudeListedModelLabel(defaultRuns),
        isDefault: true
      })
    }
  }
  addAliases(choices)
  return rows
}

export type ClaudeListedModel = {
  /** Value the CLI accepts for `--model` and `/model` (e.g. `opus[1m]`). */
  id: string
  /** The CLI's own picker label (e.g. `Opus (1M context)`). */
  label: string
  /** Names what the value resolves to on this host (e.g. `Opus 5 with 1M context …`). */
  description?: string
  /** `--effort` values this model accepts; empty when it has no effort control. */
  effortLevels: string[]
  supportsFastMode: boolean
  /** Absent when the CLI predates the field: unknown, never unsupported. */
  supportsAutoMode?: boolean
  /** Runs what the CLI's `default` row resolves to: what a chat that names no model runs. */
  isDefault?: true
  /** The versioned model the row runs, when the CLI names one. */
  resolvedModel?: string
}

const CLAUDE_MODEL_LIST_JSON_LIMITS = {
  structuralTokens: 64 * 1024,
  nestingDepth: 16
} as const

type RawControlResponse = {
  type?: unknown
  response?: {
    subtype?: unknown
    response?: { models?: unknown }
  }
}

type RawListedModel = {
  value?: unknown
  displayName?: unknown
  description?: unknown
  supportsEffort?: unknown
  supportedEffortLevels?: unknown
  supportsFastMode?: unknown
  supportsAutoMode?: unknown
  disabled?: unknown
  resolvedModel?: unknown
}

function toListedModel(value: unknown): ClaudeListedModel | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const raw = value as RawListedModel
  const id = typeof raw.value === 'string' ? raw.value.trim() : ''
  // Drop disabled placeholders (e.g. cc-update-required-1) before they can reach --model.
  if (!id || raw.disabled === true) {
    return null
  }
  const label =
    typeof raw.displayName === 'string' && raw.displayName.trim()
      ? claudeCliModelLabel(raw.displayName)
      : id
  const description =
    typeof raw.description === 'string' && raw.description.trim() ? raw.description : undefined
  const resolvedModel =
    typeof raw.resolvedModel === 'string' && raw.resolvedModel.trim()
      ? raw.resolvedModel
      : undefined
  const effortLevels =
    raw.supportsEffort === true && Array.isArray(raw.supportedEffortLevels)
      ? raw.supportedEffortLevels.filter((level): level is string => typeof level === 'string')
      : []
  return {
    id,
    label,
    ...(description ? { description } : {}),
    effortLevels,
    supportsFastMode: raw.supportsFastMode === true,
    ...(typeof raw.supportsAutoMode === 'boolean'
      ? { supportsAutoMode: raw.supportsAutoMode }
      : {}),
    ...(resolvedModel ? { resolvedModel } : {})
  }
}

export function parseClaudeModelList(stdout: string): ClaudeListedModel[] {
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = withoutTerminalEscapePrefix(rawLine.trim())
    if (!line.startsWith('{') || !line.includes('control_response')) {
      continue
    }
    let parsed: RawControlResponse
    try {
      assertJsonTextStructureWithinLimits(line, CLAUDE_MODEL_LIST_JSON_LIMITS)
      parsed = JSON.parse(line) as RawControlResponse
    } catch {
      continue
    }
    if (parsed.type !== 'control_response' || parsed.response?.subtype !== 'success') {
      continue
    }
    const models = parsed.response.response?.models
    if (!Array.isArray(models)) {
      continue
    }
    const listed = claudeListingRows(models.flatMap((entry) => toListedModel(entry) ?? [])).map(
      ({ entry, id, label, isDefault }) => ({
        ...entry,
        id,
        label,
        ...(isDefault ? { isDefault: true as const } : {})
      })
    )
    if (listed.length > 0) {
      return listed
    }
  }
  return []
}
