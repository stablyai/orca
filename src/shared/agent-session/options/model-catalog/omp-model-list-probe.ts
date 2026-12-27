import type { CommitMessageModel } from '../../../source-control/ai/generation/commit-message-agent-spec'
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

/** Parse provider/model selectors accepted by --model and /model; bare ids collide across providers. */
export function parseOmpModelList(stdout: string): CommitMessageModel[] {
  const parsed = parseJsonObject(stdout)
  if (!parsed || typeof parsed !== 'object' || !('models' in parsed)) {
    return []
  }
  const rows: unknown = parsed.models
  if (!Array.isArray(rows)) {
    return []
  }
  const byId = new Map<string, CommitMessageModel>()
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
    const name = 'name' in value && typeof value.name === 'string' ? value.name.trim() : ''
    const contextWindow =
      'contextWindow' in value && typeof value.contextWindow === 'number'
        ? value.contextWindow
        : null
    byId.set(id, {
      id,
      label: name || labelFromModelId(id),
      // Provider distinguishes identical model labels across accounts/providers.
      ...(provider ? { description: provider } : {}),
      ...(contextWindow !== null && Number.isFinite(contextWindow) && contextWindow > 0
        ? { contextWindowTokens: contextWindow }
        : {})
    })
  }
  return [...byId.values()]
}

/** The effective enabledModels patterns, or null when the probe output is unusable.
 * Scoped entries (`{ pattern, scope }`) only narrow the list when their scope is a
 * non-empty string or non-empty array; an entry with no scope, or an empty scope,
 * keeps the full list, so the whole value is unusable as a filter (null). */
export function parseOmpEnabledModels(stdout: string): string[] | null {
  const parsed = parseJsonObject(stdout)
  if (!parsed || typeof parsed !== 'object' || !('value' in parsed)) {
    return null
  }
  const value: unknown = parsed.value
  if (!Array.isArray(value)) {
    return null
  }
  const patterns: string[] = []
  for (const entry of value) {
    if (typeof entry === 'string') {
      patterns.push(entry)
      continue
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return null
    }
    const record = entry as Record<string, unknown>
    const pattern =
      typeof record.pattern === 'string'
        ? record.pattern
        : typeof record.model === 'string'
          ? record.model
          : typeof record.id === 'string'
            ? record.id
            : null
    if (pattern === null) {
      return null
    }
    const scope = record.scope
    const hasScope =
      (typeof scope === 'string' && scope.trim() !== '') ||
      (Array.isArray(scope) && scope.some((item) => typeof item === 'string' && item.trim() !== ''))
    if (!hasScope) {
      return null
    }
    patterns.push(pattern)
  }
  return patterns
}
