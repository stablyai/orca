import { yieldAgentChoicesToArgs } from '../../../agent-launch/choices/agent-choice-layers'
import { tokenizeStartupCommand } from '../../../agent-launch/startup/tui-agent-startup-shell'
import type { CatalogModel } from '../../../agent-session/options/catalog-providers/agent-session-option-catalog-types'
import { codexServiceTierForFastMode } from '../../../agent-session/options/codex-message-compiler'
import { isFastServiceTier } from '../../../agent-session/options/model-catalog/structured-agent-session-discovered-model'

type Options = Readonly<Record<string, string>>

export function codexChatSpeed(options?: Options): Record<string, string> | undefined {
  if (options?.serviceTier) {
    return { serviceTier: options.serviceTier }
  }
  return options?.fastMode ? { fastMode: options.fastMode } : undefined
}

export function rememberedCodexSpeed(
  saved?: { serviceTier?: string; fastMode?: boolean },
  args?: string
): Record<string, string> | undefined {
  const speed: Record<string, string> | undefined = saved?.serviceTier
    ? { serviceTier: saved.serviceTier }
    : typeof saved?.fastMode === 'boolean'
      ? { fastMode: String(saved.fastMode) }
      : undefined
  if (!speed || !args?.trim()) {
    return speed
  }
  // Settings arguments belong to the host shell. Never overwrite an explicit service_tier.
  let parsedAny = false
  for (const shell of ['posix', 'powershell', 'cmd'] as const) {
    const parsed = tokenizeStartupCommand(args, shell)
    if (!parsed.ok) {
      continue
    }
    parsedAny = true
    if (!yieldAgentChoicesToArgs('codex', { serviceTier: 'default' }, parsed.tokens).serviceTier) {
      return undefined
    }
  }
  return parsedAny ? speed : undefined
}

// Create and setOption accept the tier id. A first message can also carry the older toggle.
export function codexLaunchOptions(agent: string, options: Options, model?: CatalogModel): Options {
  if (agent !== 'codex' || options.fastMode === undefined) {
    return options
  }
  const { fastMode, ...rest } = options
  const tier = model?.options.find((option) => option.id === 'serviceTier')?.kind
  const fast = tier?.type === 'select' ? tier.choices.find(isFastServiceTier)?.value : undefined
  return { ...rest, serviceTier: rest.serviceTier ?? codexServiceTierForFastMode(fastMode, fast) }
}
