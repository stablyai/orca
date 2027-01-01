import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'

export type PromptSuggestionPredictorConfig =
  | { readonly mode: 'auto' }
  | { readonly mode: 'agent'; readonly agentId: TuiAgent; readonly model?: string }

/**
 * Cleanest, lowest-latency connected CLIs that never pollute the user's own session history,
 * ordered by measured latency and token efficiency.
 */
export const HISTORY_CLEAN_SIDECAR_PREDICTORS = [
  'claude',
  'codex',
  'antigravity',
  'opencode',
  'grok'
] as const satisfies readonly TuiAgent[]

/** Picks the fastest low-tier model from a live Antigravity model list unless overridden. */
export function selectFastAntigravityModelId(
  availableModelIds: readonly string[],
  preferredModelId?: string
): string | undefined {
  if (preferredModelId && availableModelIds.includes(preferredModelId)) {
    return preferredModelId
  }
  return (
    availableModelIds.find((id) => /hydrogen.*low/i.test(id)) ??
    availableModelIds.find((id) => /helium.*low/i.test(id)) ??
    availableModelIds.find((id) => /carbon.*low/i.test(id)) ??
    availableModelIds.find((id) => /(?:^|[-_])low$/i.test(id)) ??
    // A gateway's `:low` ranks after these, so a list with both keeps its pick.
    availableModelIds.find((id) => id.endsWith(':low')) ??
    availableModelIds[0]
  )
}
