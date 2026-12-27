import type { AgentSessionOptionChoice } from '../../agent-session-wire'

/** A model's standard tier, which every model runs. */
export const STANDARD_SERVICE_TIER = 'default'

/** The tier Codex names Fast, by label or id; the only one the single Fast toggle stands for. */
export function isFastServiceTier(
  tier: Pick<AgentSessionOptionChoice, 'label' | 'value'>
): boolean {
  return tier.label.toLowerCase() === 'fast' || tier.value.toLowerCase() === 'fast'
}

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

type TieredModel = { id: string; serviceTiers?: readonly AgentSessionOptionChoice[] }
const modelTierValues = (model: TieredModel | undefined) =>
  model?.serviceTiers?.map((choice) => choice.value)

/** The tier a chat at rest runs under its saved model; one no model lists is the agent's configured tier. */
export function savedEffectiveServiceTier(
  saved: { model?: string; serviceTier?: string },
  models: readonly TieredModel[]
): string | undefined {
  if (!saved.serviceTier) {
    return undefined
  }
  const model = saved.model ? models.find((entry) => entry.id === saved.model) : undefined
  return effectiveServiceTier({
    tier: saved.serviceTier,
    modelTiers: modelTierValues(model),
    fastServiceTier:
      saved.serviceTier === 'fast'
        ? model?.serviceTiers?.find(isFastServiceTier)?.value
        : undefined,
    listedTiers: models.flatMap((entry) => modelTierValues(entry) ?? []),
    reported: true
  })
}
