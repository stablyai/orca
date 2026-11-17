import type { CommitMessageAiSettings } from '../source-control/ai/generation/commit-message-ai-types'

// Why: keep agent/model maps empty so first use follows the default agent's model, not a frozen stale choice.
// A fresh object per call so callers never share mutable default maps.
export function getDefaultCommitMessageAiSettings(): CommitMessageAiSettings {
  return {
    enabled: true,
    agentId: null,
    selectedModelByAgent: {},
    discoveredModelsByAgent: {},
    selectedModelByAgentByHost: {},
    discoveredModelsByAgentByHost: {},
    selectedThinkingByModel: {},
    customPrompt: '',
    customAgentCommand: ''
  }
}
