import {
  AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS,
  type AutomaticAccountSwitchProvider
} from '../agent-accounts/automatic-switch-providers'

export type AutomaticSwitchPreferences = {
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

export type UsageLimitPreferences = AutomaticSwitchPreferences & {
  nativeChatAutoContinueAfterUsageLimit?: boolean
}

export function normalizeSwitchingByProvider(
  raw: AutomaticSwitchPreferences['automaticAccountSwitchingByProvider']
): NonNullable<AutomaticSwitchPreferences['automaticAccountSwitchingByProvider']> {
  const choices: NonNullable<AutomaticSwitchPreferences['automaticAccountSwitchingByProvider']> = {}
  for (const provider of AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS) {
    if (raw?.[provider] === false) {
      choices[provider] = false
    }
  }
  return choices
}
