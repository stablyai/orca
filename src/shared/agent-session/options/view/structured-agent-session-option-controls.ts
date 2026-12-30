import type {
  AgentSessionOptionCatalog,
  CatalogOption
} from '../catalog-providers/agent-session-option-catalog-types'
import type { TrackedNativeChatSessionOption } from '../../../native-chat/input/session-options/native-chat-session-option-state'
import { effectiveServiceTier } from '../reconciliation/structured-agent-session-effective-tier'
import { effectiveCyberAccessProgram } from '../reconciliation/structured-agent-session-effective-cyber-access-program'

const selectChoiceValues = (option: CatalogOption | undefined, id: string): string[] =>
  option?.id === id && option.kind.type === 'select'
    ? option.kind.choices.map((choice) => choice.value)
    : []

/** Apply host tier and cyber-program rules; older hosts retain their reported Flex behavior. */
export function normalizeStructuredOptionValuesUnderControls(
  catalog: AgentSessionOptionCatalog,
  controls: readonly CatalogOption[],
  values: Readonly<Record<string, TrackedNativeChatSessionOption>>,
  olderHost: boolean
): Readonly<Record<string, TrackedNativeChatSessionOption>> {
  let next = values
  const tier = next.serviceTier?.value
  const tierControl = controls.find((option) => option.id === 'serviceTier')
  if (
    typeof tier === 'string' &&
    tierControl &&
    next.serviceTier?.source !== 'applied' &&
    next.model?.source !== 'default' &&
    !(olderHost && tier === 'flex')
  ) {
    const effective = effectiveServiceTier({
      tier,
      modelTiers: selectChoiceValues(tierControl, 'serviceTier'),
      listedTiers: catalog.models.flatMap((model) =>
        model.options.flatMap((option) => selectChoiceValues(option, 'serviceTier'))
      ),
      // The answer's tier is the agent's own report when no listed model offers it.
      reported: true
    })
    if (effective !== tier) {
      next = { ...next, serviceTier: { value: effective, source: 'default' } }
    }
  }
  const cyberProgram = next.cyberAccessProgram?.value
  const cyberControl = controls.find((option) => option.id === 'cyberAccessProgram')
  if (
    typeof cyberProgram === 'string' &&
    cyberControl &&
    next.cyberAccessProgram?.source !== 'applied' &&
    next.model?.source !== 'default'
  ) {
    const effective = effectiveCyberAccessProgram({
      program: cyberProgram,
      modelPrograms: selectChoiceValues(cyberControl, 'cyberAccessProgram')
    })
    if (effective !== cyberProgram) {
      next = { ...next, cyberAccessProgram: { value: effective, source: 'default' } }
    }
  }
  return next
}
