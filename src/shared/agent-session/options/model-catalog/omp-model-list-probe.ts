import type { CommitMessageModel } from '../../../source-control/ai/generation/commit-message-agent-spec'
import { labelFromModelId } from './model-id-label'

// Use OMP’s only machine-readable listing; provider-grouped tables require brittle parsing.
export const OMP_MODEL_LIST_ARGS = ['models', '--json']

function findMatchingObjectEnd(text: string, start: number): number {
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < text.length; index += 1) {
    const ch = text[index]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
    } else if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        return index
      }
    }
  }
  return -1
}

/** The JSON object carrying `models` on stdout, tolerating leading/trailing notices with braces. */
function parseModelsEnvelope(stdout: string): { models: unknown[] } | null {
  const trimmed = stdout.replace(/^\uFEFF/, '').trim()
  if (!trimmed || !trimmed.includes('"models"')) {
    return null
  }
  try {
    const direct: unknown = JSON.parse(trimmed)
    if (direct && typeof direct === 'object' && 'models' in direct && Array.isArray(direct.models)) {
      return direct as { models: unknown[] }
    }
  } catch {
    // Update/extension notices can precede or follow the JSON payload on stdout.
  }

  const lastModelsIndex = trimmed.lastIndexOf('"models"')
  for (
    let start = trimmed.indexOf('{');
    start !== -1 && start < lastModelsIndex;
    start = trimmed.indexOf('{', start + 1)
  ) {
    const end = findMatchingObjectEnd(trimmed, start)
    if (end === -1) {
      continue
    }
    try {
      const candidate: unknown = JSON.parse(trimmed.slice(start, end + 1))
      if (
        candidate &&
        typeof candidate === 'object' &&
        'models' in candidate &&
        Array.isArray(candidate.models)
      ) {
        return candidate as { models: unknown[] }
      }
      start = end
    } catch {
      // Benign notice text containing braces; advance to the next '{'.
    }
  }
  return null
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
  const parsed = parseModelsEnvelope(stdout)
  if (!parsed) {
    return []
  }
  const byId = new Map<string, CommitMessageModel>()
  for (const row of parsed.models) {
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
