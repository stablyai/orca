import type { TuiAgent } from '../agent-launch/catalog/tui-agent'
import {
  getCommitMessageModel,
  type CommitMessageModel
} from '../source-control/ai/generation/commit-message-agent-spec'

const DYNAMIC_DEFAULT_FALLBACK_AGENTS: ReadonlySet<TuiAgent> = new Set([
  'codex',
  'antigravity',
  'opencode',
  'opencode2',
  'pi',
  'kimi',
  'muse',
  'dsh',
  'jcode'
])

const DEFAULT_LOW_THINKING_AGENTS: ReadonlySet<TuiAgent> = new Set([
  'codex',
  'claude',
  'antigravity'
])

const STATIC_FAST_FALLBACK_MODEL_BY_AGENT: Partial<Record<TuiAgent, string>> = {
  claude: 'haiku',
  amp: 'rush',
  cursor: 'auto'
}

const FAST_MODEL_TIERS_BY_AGENT: Partial<Record<TuiAgent, readonly RegExp[]>> = {
  claude: [/\bhaiku\b/iu],
  antigravity: [/\b(?:flash[-_ ]?lite|hydrogen)\b/iu, /\b(?:flash|helium)\b/iu],
  codex: [/\bluna\b/iu, /\b(?:mini|spark|nano)\b/iu],
  amp: [/^rush$/iu]
}

const GENERIC_FAST_MODEL_PATTERN =
  /\b(?:flash[-_ ]?lite|flash|haiku|luna|mini|nano|spark|fast|lite|rush)\b/iu

function modelText(entry: CommitMessageModel): string {
  return `${entry.id} ${entry.label}`
}

function compareDescendingModelVersion(a: CommitMessageModel, b: CommitMessageModel): number {
  const versionOf = (id: string): number[] => {
    const match = /(\d+(?:\.\d+)*)/u.exec(id)
    return match ? match[1]!.split('.').map(Number) : []
  }
  const va = versionOf(a.id)
  const vb = versionOf(b.id)
  const len = Math.max(va.length, vb.length)
  for (let i = 0; i < len; i++) {
    const diff = (vb[i] ?? 0) - (va[i] ?? 0)
    if (diff !== 0) {
      return diff
    }
  }
  return 0
}

/** Prefer a fast, low-cost model from the live catalog so background permission reviews stay responsive. */
export function pickFastExternalPermissionReviewerModel(
  agentId: TuiAgent,
  models: readonly CommitMessageModel[]
): CommitMessageModel | undefined {
  const selectable = models.filter((entry) => entry.id !== 'default')
  if (selectable.length === 0) {
    return undefined
  }
  const tiers = FAST_MODEL_TIERS_BY_AGENT[agentId] ?? [GENERIC_FAST_MODEL_PATTERN]
  for (const pattern of tiers) {
    const matches = selectable.filter((entry) => pattern.test(modelText(entry)))
    if (matches.length > 0) {
      return [...matches].sort(compareDescendingModelVersion)[0]
    }
  }
  return undefined
}

export function pickDefaultExternalPermissionReviewerThinkingLevel(
  modelMeta: CommitMessageModel | undefined
): string | undefined {
  const levels = modelMeta?.thinkingLevels
  if (!levels?.length) {
    return undefined
  }
  const low = levels.find((entry) => entry.id === 'low')?.id
  return low ?? modelMeta?.defaultThinkingLevel ?? levels[0]?.id
}

export function resolveExternalPermissionReviewerSelection(input: {
  agentId: TuiAgent
  explicitModel?: string
  explicitThinkingLevel?: string
  listing: readonly CommitMessageModel[] | null | undefined
  availableModels: readonly CommitMessageModel[]
  fallbackDefaultModelId: string
}): {
  model: string
  modelMeta: CommitMessageModel | undefined
  thinkingLevel: string | undefined
} {
  const explicitModel = input.explicitModel?.trim()
  const liveModels = input.listing?.filter((entry) => entry.id !== 'default') ?? []
  let model: string
  if (explicitModel) {
    model = explicitModel
  } else if (liveModels.length > 0) {
    const fast = pickFastExternalPermissionReviewerModel(input.agentId, liveModels)
    model = (fast ?? liveModels.find((entry) => entry.isDefault) ?? liveModels[0])!.id
  } else {
    const staticFast = STATIC_FAST_FALLBACK_MODEL_BY_AGENT[input.agentId]
    model =
      staticFast ??
      (DYNAMIC_DEFAULT_FALLBACK_AGENTS.has(input.agentId)
        ? 'default'
        : input.fallbackDefaultModelId)
  }

  const allModels = liveModels.length > 0 ? liveModels : input.availableModels
  const modelMeta =
    allModels.find((entry) => entry.id === model) ??
    getCommitMessageModel(input.agentId, model) ??
    (model === 'default'
      ? (allModels.find((entry) => entry.isDefault) ??
        allModels.find((entry) => entry.id !== 'default'))
      : undefined)

  const explicitThinking = input.explicitThinkingLevel?.trim()
  const thinkingLevel =
    explicitThinking ||
    pickDefaultExternalPermissionReviewerThinkingLevel(modelMeta) ||
    (DEFAULT_LOW_THINKING_AGENTS.has(input.agentId) ? 'low' : undefined)

  return { model, modelMeta, thinkingLevel }
}
