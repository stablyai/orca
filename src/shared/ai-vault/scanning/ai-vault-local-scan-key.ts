import { AI_VAULT_SCOPE_PATHS_MAX_COUNT, type AiVaultListArgs } from '../contracts/ai-vault-types'
import { requestedAiVaultSessionDepth } from './ai-vault-session-depth'

/** The local cache and coordinator entry for one scope and scan depth. */
export function aiVaultLocalScanKey(args?: AiVaultListArgs): string {
  return JSON.stringify({
    key: aiVaultLocalScanScopeKey(args),
    depth: requestedAiVaultSessionDepth(args)
  })
}

export function aiVaultHostScanScopeKey(
  args: AiVaultListArgs | undefined,
  executionHostScope: string
): string {
  const scopePaths = args?.scopePaths ?? []
  return JSON.stringify({
    scopePaths:
      scopePaths.length <= AI_VAULT_SCOPE_PATHS_MAX_COUNT
        ? [...new Set(scopePaths)].sort()
        : scopePaths,
    ...(args?.agent ? { agent: args.agent } : {}),
    executionHostScope,
    includeAntigravityIdeSessions: args?.includeAntigravityIdeSessions === true,
    ...(args?.scopeOnly === true ? { scopeOnly: true } : {})
  })
}

export function aiVaultLocalScanScopeKey(args?: AiVaultListArgs): string {
  return JSON.stringify({
    ...(args?.agent ? { agent: args.agent } : {}),
    scopePaths: [...new Set(args?.scopePaths ?? [])].sort(),
    includeAntigravityIdeSessions: args?.includeAntigravityIdeSessions === true,
    // A scope-only result lacks the newest sessions elsewhere, so it never serves a full request.
    ...(args?.scopeOnly === true ? { scopeOnly: true } : {})
  })
}
