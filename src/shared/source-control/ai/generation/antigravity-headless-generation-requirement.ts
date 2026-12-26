import type { Repo } from '../../../repository/repo-types'
import type { GlobalSettings } from '../../../settings/global-settings-types'
import type { SourceControlAiOperation } from '../settings/source-control-ai-settings-types'
import {
  resolveSourceControlAiForOperation,
  type SourceControlAiSettingsInput
} from '../source-control-ai-operation-resolution'

export type AntigravityGenerationRequestInput = {
  sourceControlAiResolvedParams?: { agentId: string }
  sourceControlAi?: GlobalSettings['sourceControlAi']
  commitMessageAi?: GlobalSettings['commitMessageAi']
  agentCmdOverrides?: GlobalSettings['agentCmdOverrides']
  defaultTuiAgent?: GlobalSettings['defaultTuiAgent']
  commitMessageDiscoveryHostKey?: string
}

/** True when a remote commit/PR generation request resolves to Antigravity (default or explicit model). */
export function requiresAntigravityHeadlessGeneration(
  operation: SourceControlAiOperation,
  params: AntigravityGenerationRequestInput | null | undefined,
  repo?: Pick<Repo, 'sourceControlAi'> | null
): boolean {
  if (!params) {
    return false
  }
  if (params.sourceControlAiResolvedParams) {
    return params.sourceControlAiResolvedParams.agentId === 'antigravity'
  }
  const settings: SourceControlAiSettingsInput = {
    ...(params.commitMessageAi !== undefined ? { commitMessageAi: params.commitMessageAi } : {}),
    ...(params.sourceControlAi !== undefined ? { sourceControlAi: params.sourceControlAi } : {}),
    ...(params.agentCmdOverrides !== undefined
      ? { agentCmdOverrides: params.agentCmdOverrides }
      : {}),
    ...(params.defaultTuiAgent !== undefined ? { defaultTuiAgent: params.defaultTuiAgent } : {})
  }
  const resolved = resolveSourceControlAiForOperation({
    settings,
    repo,
    operation,
    discoveryHostKey: params.commitMessageDiscoveryHostKey
  })
  return resolved.ok && resolved.value.params.agentId === 'antigravity'
}
