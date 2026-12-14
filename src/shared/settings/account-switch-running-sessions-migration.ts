import type { AccountSwitchRunningSessionsPreference } from '../agent-accounts/manual-account-switch-types'

const mapLegacy = (v: unknown): 'move' | 'keep' | 'ask' =>
  v === 'restart' ? 'move' : v === 'keep' ? 'keep' : 'ask'

/** Deterministic raw migration before defaults: valid new key wins (including explicit `ask`);
 *  otherwise preserve a single or agreed legacy choice; conflicts, old `ask`, or `choose` -> `ask`. */
export function resolveAccountSwitchRunningSessions(
  raw: Readonly<Record<string, unknown>>
): AccountSwitchRunningSessionsPreference {
  const explicit = raw.accountSwitchRunningSessions
  if (explicit === 'ask' || explicit === 'move' || explicit === 'keep') {
    return explicit
  }
  const present = [
    raw.claudeAccountSwitchRunningSessions,
    raw.antigravityAccountSwitchRunningSessions
  ]
    .filter((v) => v !== undefined)
    .map(mapLegacy)
  if (present.length === 0) {
    return 'ask'
  }
  return present.every((c) => c === 'move')
    ? 'move'
    : present.every((c) => c === 'keep')
      ? 'keep'
      : 'ask'
}

export const retireLegacyAccountSwitchSettingsPatch = (
  value: AccountSwitchRunningSessionsPreference
) => ({
  accountSwitchRunningSessions: value,
  claudeAccountSwitchRunningSessions: undefined,
  antigravityAccountSwitchRunningSessions: undefined
})
