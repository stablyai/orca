import type { CommitMessageModel } from '../../../source-control/ai/generation/commit-message-agent-spec'
import type { AgentSessionOptionChoice } from '../../agent-session-wire'
import { labelFromModelId } from './model-id-label'

// Use OMP’s only machine-readable listing; provider-grouped tables require brittle parsing.
export const OMP_MODEL_LIST_ARGS = ['models', '--json']

/** Effective enabledModels patterns after OMP resolves config layers and path scopes. */
export const OMP_ENABLED_MODELS_ARGS = ['config', 'get', 'enabledModels', '--json']

/** The outermost JSON value on stdout, or null when none parses. */
function parseJsonObject(stdout: string): unknown {
  const trimmed = stdout.trim()
  try {
    return JSON.parse(trimmed)
  } catch {
    // Update/extension notices can precede the outermost JSON object on stdout.
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start === -1 || end <= start) {
      return null
    }
    try {
      return JSON.parse(trimmed.slice(start, end + 1))
    } catch {
      return null
    }
  }
}

/** OMP's `provider/model` selector, the id its listing and `--model` share. */
export function ompModelSelector(
  provider: string | undefined,
  model: string | undefined
): string | null {
  return provider && model ? `${provider}/${model}` : null
}

type OmpModelRow = { id: string; provider: string; value: object }

/** Rows by the provider/model selector --model and /model accept; bare ids collide across providers. */
function parseOmpModelRows(stdout: string): OmpModelRow[] {
  const parsed = parseJsonObject(stdout)
  if (!parsed || typeof parsed !== 'object' || !('models' in parsed)) {
    return []
  }
  const rows: unknown = parsed.models
  if (!Array.isArray(rows)) {
    return []
  }
  const byId = new Map<string, OmpModelRow>()
  for (const row of rows) {
    const value: unknown = row
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      continue
    }
    const provider =
      'provider' in value && typeof value.provider === 'string' ? value.provider.trim() : ''
    const bareId = 'id' in value && typeof value.id === 'string' ? value.id.trim() : ''
    const selector =
      'selector' in value && typeof value.selector === 'string' ? value.selector.trim() : ''
    const id = selector || ompModelSelector(provider, bareId)
    if (!id || byId.has(id)) {
      continue
    }
    byId.set(id, { id, provider, value })
  }
  return [...byId.values()]
}

export function parseOmpModelList(stdout: string): CommitMessageModel[] {
  return parseOmpModelRows(stdout).map(({ id, provider, value }) => {
    const name = 'name' in value && typeof value.name === 'string' ? value.name.trim() : ''
    const contextWindow =
      'contextWindow' in value && typeof value.contextWindow === 'number'
        ? value.contextWindow
        : null
    return {
      id,
      label: name || labelFromModelId(id),
      // Provider distinguishes identical model labels across accounts/providers.
      ...(provider ? { description: provider } : {}),
      ...(contextWindow !== null && Number.isFinite(contextWindow) && contextWindow > 0
        ? { contextWindowTokens: contextWindow }
        : {})
    }
  })
}

/** Each model's efforts as `omp acp` words them; the listing omits which models refuse Off (OMP clamps it). */
export function parseOmpModelEfforts(stdout: string): Map<string, AgentSessionOptionChoice[]> {
  const efforts = new Map<string, AgentSessionOptionChoice[]>()
  for (const { id, value } of parseOmpModelRows(stdout)) {
    const thinking: unknown = 'thinking' in value ? value.thinking : undefined
    // Null is a model without effort levels.
    const levels: unknown = thinking === null ? [] : thinking
    if (
      !Array.isArray(levels) ||
      !levels.every((level): level is string => typeof level === 'string')
    ) {
      continue
    }
    efforts.set(id, [
      { value: 'off', label: 'Off' },
      { value: 'auto', label: 'Auto', description: 'Auto-detect per prompt' },
      ...levels.map((level) => ({ value: level, label: level }))
    ])
  }
  return efforts
}

/** The effective enabledModels patterns, or null when the probe output is unusable. */
export function parseOmpEnabledModels(stdout: string): string[] | null {
  const parsed = parseJsonObject(stdout)
  if (!parsed || typeof parsed !== 'object' || !('value' in parsed)) {
    return null
  }
  const value: unknown = parsed.value
  if (
    !Array.isArray(value) ||
    !value.every((entry): entry is string => typeof entry === 'string')
  ) {
    return null
  }
  return value
}
