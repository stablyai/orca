import type { AntigravityChatAuthConfig } from '../agent-accounts/antigravity/antigravity-chat-auth-config'
import type { SourceControlAiSettings } from '../source-control/ai/settings/source-control-ai-settings-types'
import type { SourceControlAiModelEdits } from '../source-control/ai/settings/source-control-ai-action-model-edits'
import type { SourceControlActionRecipe } from '../source-control/ai/recipes/source-control-ai-actions'

export type HostChatNaming = {
  sourceControlAi: SourceControlAiSettings
  antigravityChatNaming: boolean
  antigravityAuthMethod?: AntigravityChatAuthConfig['method']
  hasCustomCommand: boolean
}

export type HostChatNamingUpdate = Pick<
  SourceControlActionRecipe,
  'agentId' | 'agentArgs' | 'commandInputTemplate'
> & { modelEdits?: SourceControlAiModelEdits }
