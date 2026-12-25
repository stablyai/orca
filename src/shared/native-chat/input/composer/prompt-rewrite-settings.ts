import type { GlobalSettings } from '../../../settings/global-settings-types'
import { normalizeSourceControlAiSettings } from '../../../source-control/ai/settings/source-control-ai-settings'
import type { CustomAgentId } from '../../../source-control/ai/generation/commit-message-agent-spec'
import type {
  SourceControlAiModelChoice,
  SourceControlAiSettings,
  SourceControlAiSettingsPatch
} from '../../../source-control/ai/settings/source-control-ai-settings-types'
import type { TuiAgent } from '../../../agent-launch/catalog/tui-agent'

export type NativeChatPromptRewriteSettings = {
  agentId?: TuiAgent | CustomAgentId | null
  commandInputTemplate?: string
  rewriteCommand?: string
  modelChoice?: SourceControlAiModelChoice
}

type RewriteSettings = Pick<
  GlobalSettings,
  'sourceControlAi' | 'commitMessageAi' | 'nativeChatPromptRewrite'
>

export function resolvePromptRewriteSourceControlAi(
  settings: RewriteSettings
): SourceControlAiSettings {
  const source = normalizeSourceControlAiSettings(
    settings.sourceControlAi,
    settings.commitMessageAi
  )
  const saved = settings.nativeChatPromptRewrite
  const legacy = source.actions?.promptRewrite
  const agentId = saved?.agentId === undefined ? legacy?.agentId : saved.agentId
  return {
    ...source,
    customAgentCommand: saved?.rewriteCommand ?? '',
    actions: {
      ...source.actions,
      promptRewrite: {
        agentId,
        commandInputTemplate: saved?.commandInputTemplate ?? legacy?.commandInputTemplate
      }
    },
    modelOverridesByOperation: {
      ...source.modelOverridesByOperation,
      promptRewrite: saved ? saved.modelChoice : source.modelOverridesByOperation?.promptRewrite
    }
  }
}

export function applyPromptRewritePatch(
  settings: RewriteSettings,
  patch: SourceControlAiSettingsPatch
): NativeChatPromptRewriteSettings {
  const current = resolvePromptRewriteSourceControlAi(settings)
  const source = { ...current, ...(typeof patch === 'function' ? patch(current) : patch) }
  const recipe = source.actions?.promptRewrite
  return {
    agentId: recipe?.agentId ?? null,
    commandInputTemplate: recipe?.commandInputTemplate,
    rewriteCommand: source.customAgentCommand,
    modelChoice: source.modelOverridesByOperation?.promptRewrite
  }
}
