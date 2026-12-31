import {
  AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS,
  type AutomaticAccountSwitchProvider
} from '../agent-accounts/automatic-switch-providers'
import {
  isActualPlainObject,
  isReservedPrototypeKey,
  noReservedDeep
} from '../validation/settings-object-guards'

/** Which saved account a switch tries first: the next one in the list, or the one whose week resets soonest. */
export const AUTOMATIC_ACCOUNT_SWITCH_STRATEGIES = ['rotation', 'resets-first'] as const
export type AutomaticAccountSwitchStrategy = (typeof AUTOMATIC_ACCOUNT_SWITCH_STRATEGIES)[number]

export type AutomaticSwitchPreferences = {
  /** Absent means 'rotation'. */
  automaticAccountSwitchStrategy?: AutomaticAccountSwitchStrategy
  automaticAccountSwitching?: boolean
  automaticAccountSwitchingByProvider?: Partial<Record<AutomaticAccountSwitchProvider, boolean>>
}

export function switchProviderForAgent(agent?: string): AutomaticAccountSwitchProvider | undefined {
  const key = agent === 'opencode2' ? 'opencode' : agent
  return AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS.find((provider) => provider === key)
}

export function isAutomaticSwitchingOn(
  settings: AutomaticSwitchPreferences | null | undefined,
  agent?: string
): boolean {
  if (settings?.automaticAccountSwitching !== true) {
    return false
  }
  const choices = settings.automaticAccountSwitchingByProvider
  const provider = choices && switchProviderForAgent(agent)
  return !provider || choices?.[provider] !== false
}

export function normalizeSwitchingByProvider(
  raw: AutomaticSwitchPreferences['automaticAccountSwitchingByProvider']
): NonNullable<AutomaticSwitchPreferences['automaticAccountSwitchingByProvider']> {
  if (!isActualPlainObject(raw)) {
    return {}
  }
  const entries = Object.entries(raw).filter(([k, v]) =>
    isReservedPrototypeKey(k)
      ? false
      : AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS.some((p) => p === k)
        ? v === false
        : noReservedDeep(v)
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: known providers are narrowed to false and non-reserved future provider keys are preserved.
  return Object.fromEntries(entries) as NonNullable<
    AutomaticSwitchPreferences['automaticAccountSwitchingByProvider']
  >
}
