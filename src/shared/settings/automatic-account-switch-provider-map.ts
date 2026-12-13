import type { AutomaticAccountSwitchProvider } from './host-owned-settings'

/** Puts back one provider's entry as it was before a switch; an empty map becomes undefined. */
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
