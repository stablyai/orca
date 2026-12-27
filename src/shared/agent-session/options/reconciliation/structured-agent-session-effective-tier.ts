import { isFastServiceTier } from '../model-catalog/structured-agent-session-discovered-model'
import type { AgentSessionModelOption } from '../model-catalog/agent-session-model-option'

export const isCodexFastId = (id: unknown) =>
  typeof id === 'string' && /^(fast|priority)$/i.test(id)

/** A model's standard tier, which every model runs. */
export const STANDARD_SERVICE_TIER = 'default'

/** Unlisted model tiers fall back to Standard unless the agent reports a configured tier no model lists.
 * Unknown model tier lists preserve the value. */
export function effectiveServiceTier(input: {
  tier: string
  modelTiers: readonly string[] | undefined
  fastServiceTier?: string
  listedTiers: readonly string[]
  reported: boolean
}): string {
  const { tier, modelTiers } = input
  if (tier === STANDARD_SERVICE_TIER || !modelTiers || modelTiers.includes(tier)) {
    return tier
  }
  // A legacy Fast toggle can reach create before the client knows the model's native tier id.
  if (tier === 'fast' && input.fastServiceTier && modelTiers.includes(input.fastServiceTier)) {
    return input.fastServiceTier
  }
  return input.reported && !input.listedTiers.includes(tier) ? tier : STANDARD_SERVICE_TIER
}

type TieredModel = Pick<AgentSessionModelOption, 'id' | 'isDefault' | 'serviceTiers'>
const modelTierValues = (model: TieredModel | undefined) =>
  model?.serviceTiers?.map((choice) => choice.value)

/** Resolve a saved Fast pick under the chat’s model or its listed default. */
export function savedEffectiveServiceTier(
  saved: { model?: string; serviceTier?: string },
  models: readonly TieredModel[]
): string | undefined {
  const fast = saved.serviceTier === 'fast'
  const model = saved.serviceTier
    ? models.find((entry) => (saved.model ? entry.id === saved.model : fast && entry.isDefault))
    : undefined
  return (
    saved.serviceTier &&
    effectiveServiceTier({
      tier: saved.serviceTier,
      modelTiers: modelTierValues(model),
      fastServiceTier: fast ? model?.serviceTiers?.find(isFastServiceTier)?.value : undefined,
      listedTiers: fast ? [] : models.flatMap((entry) => modelTierValues(entry) ?? []),
      reported: !fast
    })
  )
}
