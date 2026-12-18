import { claudeBackgroundArgs } from '../../../text-generation/launch/claude-background-run-isolation'
import { assertJsonTextStructureWithinLimits } from '../../../json-stream/json-text-structure-limit'
import { withoutTerminalEscapePrefix } from '../../../json-stream/terminal-escape-prefix'
import { baseModelId, labelFromModelId, withoutClaudeVendor } from './model-id-label'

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

/** The CLI names an alias `Opus 5.5` but a full id `Claude Opus 5.5`. Claude's lists sit under the Claude agent,
 *  so drop the vendor before a `<family> <version>` name only; a custom name (`Claude via Gateway`) stays whole. */
export function claudeCliModelLabel(displayName: string): string {
  return /^Claude [a-z]+ \d/i.test(displayName) ? withoutClaudeVendor(displayName) : displayName
}

function contextHint(value: string): string | undefined {
  const size = value.match(/\[(\d+[km])\]$/i)?.[1]
  return size ? ` (${size.toUpperCase()} context)` : undefined
}

export function claudeResolvedModelLabel(value: string, id: string, label: string): string {
  if (id === value) {
    return label
  }
  const base = baseModelId(value)
  if (label === value || baseModelId(id) !== base) {
    return claudeListedModelLabel(id)
  }
  const hint = contextHint(value)
  return hint && id.toLowerCase() === base && label.toLowerCase().endsWith(hint.toLowerCase())
    ? label.slice(0, -hint.length)
    : label
}

/** Disambiguate a duplicate CLI name by context window, then by alias id. */
export function claudeAliasLabel(
  alias: string,
  label: string,
  listed: readonly { id: string; label: string }[]
): string {
  const taken = (candidate: string) => listed.some((row) => row.label === candidate)
  if (!taken(label)) {
    return label
  }
  const hint = contextHint(alias)
  if (
    hint &&
    listed.some((row) => row.label === label && baseModelId(row.id) === baseModelId(alias))
  ) {
    const contextLabel = label + hint
    if (!taken(contextLabel)) {
      return contextLabel
    }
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
    ...(typeof raw.supportsAutoMode === 'boolean' ? { supportsAutoMode: raw.supportsAutoMode } : {})
  }
}

function valueOf(entry: unknown): unknown {
  return entry && typeof entry === 'object' && 'value' in entry ? entry.value : undefined
}

function resolvedModelOf(entry: unknown): string | null {
  const resolved =
    entry && typeof entry === 'object' && 'resolvedModel' in entry ? entry.resolvedModel : undefined
  return typeof resolved === 'string' && resolved.trim() ? resolved : null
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
    // Key rows by the versioned model they run, like the native-chat listing, so
    // a remembered model matches here; an alias no row is keyed by stays listed.
    const rows = models.filter((entry) => valueOf(entry) !== 'default')
    const defaultRuns = resolvedModelOf(models.find((entry) => valueOf(entry) === 'default'))
    const listed: ClaudeListedModel[] = []
    for (const entry of [...rows, ...models.filter((entry) => !rows.includes(entry))]) {
      const model = toListedModel(entry)
      const resolved = resolvedModelOf(entry)
      const id = resolved ?? model?.id
      if (!model || !id || id === 'default' || listed.some((row) => row.id === id)) {
        continue
      }
      listed.push({
        ...model,
        id,
        ...(resolved ? { resolvedModel: resolved } : {}),
        label: claudeResolvedModelLabel(model.id, id, model.label),
        ...(defaultRuns !== null && id === defaultRuns ? { isDefault: true as const } : {})
      })
    }
    for (const entry of rows) {
      const model = toListedModel(entry)
      const resolved = resolvedModelOf(entry)
      if (model && !listed.some((row) => row.id === model.id)) {
        listed.push({
          ...model,
          label: claudeAliasLabel(model.id, model.label, listed),
          ...(resolved ? { resolvedModel: resolved } : {})
        })
      }
    }
    if (listed.length > 0) {
      return listed
    }
  }
  return []
}
