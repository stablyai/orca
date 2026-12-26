import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'

// Why: Goose supports session-only model selection over ACP chat (models come from discovery), not via CLI flags.
export const GOOSE_LAUNCH_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  models: [],
  modelApply: {}
}
