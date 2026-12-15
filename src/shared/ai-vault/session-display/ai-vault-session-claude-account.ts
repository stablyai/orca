import { isLegacyAgentSessionAccountHome } from '../../agent-session/lifecycle/accounts/agent-session-account-home'
import type { AiVaultSession } from '../contracts/ai-vault-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'

/** Undefined lists every account; null lists System default; an id lists that saved account. */
export type AiVaultClaudeAccountFilter = string | null | undefined

// An Orca account folder is <dataRoot>/claude-profiles/<accountId>/home.
const ACCOUNT_HOME = /[\\/]claude-profiles[\\/]([A-Za-z0-9_-]+)[\\/]home[\\/]?$/

/** The saved account a Claude session ran on: null for System default, undefined when unknown
 *  (another agent, or a terminal session in shared history). */
export function aiVaultSessionClaudeAccountId(
  session: Pick<AiVaultSession, 'agent' | 'accountHome'>
): string | null | undefined {
  const home = session.accountHome
  if (session.agent !== 'claude' || home === undefined) {
    return undefined
  }
  if (home === null || !isLegacyAgentSessionAccountHome(home)) {
    return null
  }
  return ACCOUNT_HOME.exec(home.path)?.[1] ?? null
}

// Its transcripts sit in <account home>/projects/.
const ACCOUNT_PROJECTS = /[\\/]claude-profiles[\\/]([A-Za-z0-9_-]+)[\\/]home[\\/]projects[\\/]/

/** A search hit or a scan row not yet attributed carries no account, but a transcript inside an account whose history is separate
 *  can only be that account's; a shared account's folder links to System default's history. */
function isolatedHistoryAccountId(
  session: Pick<AiVaultSession, 'agent' | 'accountHome' | 'filePath' | 'executionHostId'>,
  isolatedAccountIds: ReadonlySet<string> | undefined
): string | undefined {
  if (
    !isolatedAccountIds?.size ||
    session.agent !== 'claude' ||
    session.accountHome !== undefined
  ) {
    return undefined
  }
  if (session.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
    return undefined
  }
  const accountId = ACCOUNT_PROJECTS.exec(session.filePath)?.[1]
  return accountId && isolatedAccountIds.has(accountId) ? accountId : undefined
}

export function matchesAiVaultClaudeAccountFilter(
  session: Pick<AiVaultSession, 'agent' | 'accountHome' | 'filePath' | 'executionHostId'>,
  filter: AiVaultClaudeAccountFilter,
  isolatedAccountIds?: ReadonlySet<string>
): boolean {
  if (filter === undefined) {
    return true
  }
  const knownAccountId = aiVaultSessionClaudeAccountId(session)
  const accountId =
    knownAccountId === undefined
      ? isolatedHistoryAccountId(session, isolatedAccountIds)
      : knownAccountId
  return accountId === filter
}
