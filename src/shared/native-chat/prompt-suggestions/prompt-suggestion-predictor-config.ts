import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'

export type PromptSuggestionPredictorConfig =
  | { readonly mode: 'auto' }
  | { readonly mode: 'agent'; readonly agentId: TuiAgent; readonly model?: string }

export type PredictionPolicy = {
  currentAgent: boolean
  authorizedRoute?: string
}

export const HISTORY_CLEAN_SIDECAR_PREDICTORS = [
  'claude',
  'codex',
  'antigravity',
  'grok'
] as const satisfies readonly TuiAgent[]

export function isPredictionModelId(model: string): boolean {
  return (
    /^[a-z0-9_][a-z0-9_.:+/-]{0,159}$/i.test(model) &&
    !/^(auto|default)$/i.test(model) &&
    !model.includes('..') &&
    !model.includes('//') &&
    !/(^|\/)[a-z]:\//i.test(model)
  )
}

export type PredictionReport = {
  agent: string
  source: 'session' | 'isolated' | 'fallback' | 'native'
  status:
    | 'suggestion'
    | 'empty'
    | 'cancelled'
    | 'failed'
    | 'unsupported'
    | 'cold-cache'
    | 'authorization-required'
    | 'model-required'
    | 'model-mismatch'
  requested?: string
  actual?: string
  effort?: string
  elapsedMs?: number
  input?: number
  output?: number
  cacheRead?: number
  cacheWrite?: number
  cacheHit?: number
  costUsd?: number
  costBasis?: 'agent' | 'estimate'
  totals?: {
    displayed: number
    accepted: number
    attempts: number
    metered: number
    priced: number
    knownCostUsd: number
  }
}
