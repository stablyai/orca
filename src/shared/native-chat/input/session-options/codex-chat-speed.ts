import { nextCodexSpeedOrder, type CodexSpeedEdit } from '../native-chat-session-options'
import { yieldAgentChoicesToArgs } from '../../../agent-launch/choices/agent-choice-layers'
import { tokenizeStartupCommand } from '../../../agent-launch/startup/tui-agent-startup-shell'
import type { AgentSessionModelOption } from '../../../agent-session/options/model-catalog/agent-session-model-option'
import type { AgentSessionModelCatalogResult } from '../../../agent-session/agent-session-wire'
import { listedModelDescribing } from '../../../agent-session/options/model-catalog/structured-agent-session-listed-model'
import type { CatalogModel } from '../../../agent-session/options/catalog-providers/agent-session-option-catalog-types'
import { codexServiceTierForFastMode } from '../../../agent-session/options/codex-message-compiler'
import { isCodexFastId } from '../../../agent-session/options/reconciliation/structured-agent-session-effective-tier'
import { isFastServiceTier } from '../../../agent-session/options/model-catalog/structured-agent-session-discovered-model'

type Options = Readonly<Record<string, string>>

export type CodexSwitchSpeed = CodexSpeedEdit & { modelId: string }

export function codexSwitchSpeed(
  agent: string,
  options: Options | undefined,
  catalog: AgentSessionModelCatalogResult | undefined,
  seedModel?: string
): CodexSwitchSpeed | undefined {
  const tier = options?.serviceTier
  if (agent !== 'codex' || !tier || !catalog || catalog.origin === 'unknown') {
    return undefined
  }
  const { models } = catalog
  const id = options.model ?? seedModel
  const row = id
    ? listedModelDescribing(models, undefined, id)
    : models.find((model) => model.isDefault)
  // Without a model, a listed row allows persistence but can't give a native id Fast semantics.
  const modelId = id ?? row?.id ?? models.find((model) => model.serviceTiers?.length)?.id
  const fastServiceTier =
    row?.serviceTiers?.find(isFastServiceTier)?.value === tier ? tier : undefined
  return modelId ? { modelId, speedOrder: nextCodexSpeedOrder(), fastServiceTier } : undefined
}

// Tier ids are local to each model. Only carry Fast by meaning.
export function switchModelTier(
  models: readonly AgentSessionModelOption[],
  from: string,
  to: string,
  tier: string
): string {
  const listed = (id: string) =>
    listedModelDescribing(models, undefined, id)?.serviceTiers?.find((item) => item.value === tier)
  const before = listed(from)
  if (before && isFastServiceTier(before)) {
    return 'fast'
  }
  const after = before && listed(to)
  return after && isFastServiceTier(after) ? 'default' : tier
}

// A switch accepts service tiers, including when the picker offers a legacy Fast toggle.
export function normalizeCodexSwitchSpeed(
  options: Record<string, string>,
  catalog: AgentSessionModelCatalogResult | undefined,
  modelId: string | undefined,
  toggle?: string | boolean
): void {
  delete options.fastMode
  if (toggle !== undefined) {
    options.serviceTier = toggle === true || toggle === 'true' ? 'fast' : 'default'
  }
  const tier = options.serviceTier
  if (!catalog || !isCodexFastId(tier)) {
    return
  }
  const listed = catalog.origin !== 'unknown' ? catalog : undefined
  const models = listed?.models ?? []
  const row = modelId
    ? listedModelDescribing(models, undefined, modelId)
    : models.find((model) => model.isDefault)
  const offers = (model: AgentSessionModelOption) =>
    model.serviceTiers?.some(tier === 'fast' ? isFastServiceTier : (item) => item.value === tier)
  // Without a model or a default the picker can still show a named tier from the list.
  const offered =
    !modelId && !row
      ? models.some(offers)
      : row?.serviceTiers?.length
        ? offers(row)
        : tier === 'fast' && row?.supportsFastMode && listed?.fastModeSupport?.supported !== false
  if (!offered) {
    options.serviceTier = 'default'
  }
}

type Speed = { serviceTier?: string; fastMode?: boolean | string }

export function codexChatSpeed(options?: Speed): Record<string, string> | undefined {
  if (options?.serviceTier) {
    return { serviceTier: options.serviceTier }
  }
  const fast = options?.fastMode
  return fast || fast === false ? { fastMode: String(fast) } : undefined
}

export function rememberedCodexSpeed(
  saved?: { serviceTier?: string; fastMode?: boolean },
  args?: string
): Record<string, string> | undefined {
  const speed = codexChatSpeed(saved)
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

export function codexListedFastTier(model?: CatalogModel): string | undefined {
  const tier = model?.options.find((option) => option.id === 'serviceTier')?.kind
  return tier?.type === 'select' ? tier.choices.find(isFastServiceTier)?.value : undefined
}

// Create and setOption accept the tier id. A first message can also carry the older toggle.
export function codexLaunchOptions(agent: string, options: Options, model?: CatalogModel): Options {
  if (agent !== 'codex' || options.fastMode === undefined) {
    return options
  }
  const { fastMode, ...rest } = options
  const fast = codexListedFastTier(model)
  return { ...rest, serviceTier: rest.serviceTier ?? codexServiceTierForFastMode(fastMode, fast) }
}
