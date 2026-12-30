import { AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS } from '../agent-accounts/automatic-switch-providers'
import {
  finiteTimestamp,
  mergeAutomaticAccountSwitchHandledCuts
} from './automatic-switch-walk-cuts'
import { isAutomaticSwitchingOn } from './automatic-account-switching'
import type {
  AutomaticAccountSwitchFloors,
  AutomaticAccountSwitchProvider,
  AutomaticAccountSwitchSettings
} from './host-owned-settings'

export function automaticAccountSwitchAfter(
  settings: AutomaticAccountSwitchSettings,
  provider?: AutomaticAccountSwitchProvider
): number {
  if (!isAutomaticSwitchingOn(settings, provider)) {
    return Infinity
  }
  if (!provider) {
    return 0
  }
  return Math.max(
    finiteTimestamp(settings.automaticAccountSwitchHistory?.[provider]?.through),
    finiteTimestamp(settings.automaticAccountSwitchFloors?.[provider])
  )
}
/** A person decided what the host runs: quota stops that ended by `now` no longer move it. */
export function dismissAutomaticAccountSwitchCuts(
  settings: Pick<AutomaticAccountSwitchSettings, 'automaticAccountSwitchFloors'>,
  providers: readonly AutomaticAccountSwitchProvider[],
  now = Date.now()
): Required<Pick<AutomaticAccountSwitchSettings, 'automaticAccountSwitchFloors'>> {
  const floors: AutomaticAccountSwitchFloors = {}
  for (const provider of AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS) {
    const floor = Math.max(
      finiteTimestamp(settings.automaticAccountSwitchFloors?.[provider]),
      providers.includes(provider) ? now : 0
    )
    if (floor > 0) {
      floors[provider] = floor
    }
  }
  return { automaticAccountSwitchFloors: floors }
}
export function readAutomaticAccountSwitchHandledCuts(
  settings: Pick<AutomaticAccountSwitchSettings, 'automaticAccountSwitchHandledCuts'>,
  provider: AutomaticAccountSwitchProvider
): Set<string> {
  const raw = settings.automaticAccountSwitchHandledCuts?.[provider]
  return new Set(Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : [])
}
export function restoreAutomaticAccountSwitchProviderMap<T>(
  current: Partial<Record<AutomaticAccountSwitchProvider, T>> | undefined,
  provider: AutomaticAccountSwitchProvider,
  previous: T | undefined
): Partial<Record<AutomaticAccountSwitchProvider, T>> | undefined {
  const next = { ...current }
  if (previous === undefined) {
    delete next[provider]
  } else {
    next[provider] = previous
  }
  return Object.keys(next).length > 0 ? next : undefined
}
export function nextAutomaticAccountSwitchState(
  settings: AutomaticAccountSwitchSettings,
  provider: AutomaticAccountSwitchProvider,
  cooldownKey: string | undefined,
  resetAt: number,
  handledCutIds: readonly string[],
  now: number,
  extraCooldowns?: Readonly<Record<string, number>>
): Pick<AutomaticAccountSwitchSettings, 'accountCooldowns' | 'automaticAccountSwitchHandledCuts'> {
  const nextCooldowns: Record<string, number> = {}
  const addCooldowns = (source: Readonly<Record<string, number>> | undefined) => {
    for (const [key, until] of Object.entries(source ?? {})) {
      if (Number.isFinite(until) && until > now) {
        nextCooldowns[key] = Math.max(nextCooldowns[key] ?? 0, until)
      }
    }
  }
  addCooldowns(settings.accountCooldowns?.[provider])
  if (cooldownKey && Number.isFinite(resetAt) && resetAt > now) {
    nextCooldowns[cooldownKey] = Math.max(nextCooldowns[cooldownKey] ?? 0, resetAt)
  }
  addCooldowns(extraCooldowns)
  const seen = readAutomaticAccountSwitchHandledCuts(settings, provider)
  return {
    accountCooldowns: { ...settings.accountCooldowns, [provider]: nextCooldowns },
    automaticAccountSwitchHandledCuts: {
      ...settings.automaticAccountSwitchHandledCuts,
      [provider]: mergeAutomaticAccountSwitchHandledCuts(seen, handledCutIds)
    }
  }
}
