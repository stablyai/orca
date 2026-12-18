import type { GlobalSettings } from '../../../settings/global-settings-types'
import { normalizeSourceControlAiSettings } from '../../../source-control/ai/settings/source-control-ai-settings'
import type { CustomAgentId } from '../../../source-control/ai/generation/commit-message-agent-spec'
import type {
  SourceControlAiModelChoice,
  SourceControlAiSettings
} from '../../../source-control/ai/settings/source-control-ai-settings-types'
import type { TuiAgent } from '../../../agent-launch/catalog/tui-agent'

export type NativeChatPromptRewriteSettings = {
  agentId?: TuiAgent | CustomAgentId | null
  commandInputTemplate?: string
  agentArgs?: string
  customAgentCommand?: string
  modelChoice?: SourceControlAiModelChoice
}

export function resolvePromptRewriteSourceControlAi(
  settings: Pick<GlobalSettings, 'sourceControlAi' | 'commitMessageAi' | 'nativeChatPromptRewrite'>
): SourceControlAiSettings {
  const source = normalizeSourceControlAiSettings(
    settings.sourceControlAi,
    settings.commitMessageAi
  )
  const saved = settings.nativeChatPromptRewrite
  if (!saved) {
    return source
  }
  return {
    ...source,
    ...(saved.customAgentCommand !== undefined
      ? { customAgentCommand: saved.customAgentCommand }
      : {}),
    actions: {
      ...source.actions,
      promptRewrite: {
        ...source.actions?.promptRewrite,
        ...(saved.agentId !== undefined ? { agentId: saved.agentId } : {}),
        ...(saved.commandInputTemplate !== undefined
          ? { commandInputTemplate: saved.commandInputTemplate }
          : {}),
        ...(saved.agentArgs !== undefined ? { agentArgs: saved.agentArgs } : {})
      }
    },
    ...(saved.modelChoice
      ? {
          modelOverridesByOperation: {
            ...source.modelOverridesByOperation,
            promptRewrite: saved.modelChoice
          }
        }
      : {})
  }
}

export function promptRewriteSettingsFromSourceControlAi(
  source: SourceControlAiSettings
): NativeChatPromptRewriteSettings {
  const recipe = source.actions?.promptRewrite
  return {
    ...(recipe?.agentId !== undefined ? { agentId: recipe.agentId } : {}),
    ...(recipe?.commandInputTemplate !== undefined
      ? { commandInputTemplate: recipe.commandInputTemplate }
      : {}),
    ...(recipe?.agentArgs !== undefined ? { agentArgs: recipe.agentArgs } : {}),
    ...(source.customAgentCommand ? { customAgentCommand: source.customAgentCommand } : {}),
    ...(source.modelOverridesByOperation?.promptRewrite
      ? { modelChoice: source.modelOverridesByOperation.promptRewrite }
      : {})
  }
}
