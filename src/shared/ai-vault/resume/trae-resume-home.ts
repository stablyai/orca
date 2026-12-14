import { isLegacyAgentSessionAccountHome } from '../../agent-session/lifecycle/accounts/agent-session-account-home'
import type { AiVaultSession } from '../contracts/ai-vault-types'

/** TRAECLI_HOME from a session's recorded account home, for resumes outside the discovery process. */
export function traeHomeFromAccountHome(
  accountHome: AiVaultSession['accountHome'] | null | undefined
): string | null {
  return accountHome &&
    isLegacyAgentSessionAccountHome(accountHome) &&
    accountHome.variable === 'TRAECLI_HOME'
    ? accountHome.path
    : null
}
