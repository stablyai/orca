import type { AiVaultListArgs } from '../contracts/ai-vault-types'
import { requestedAiVaultSessionDepth } from './ai-vault-session-depth'

/** The local cache and coordinator entry for one scope and scan depth. */
export function aiVaultLocalScanKey(args?: AiVaultListArgs): string {
  return JSON.stringify({
    key: aiVaultLocalScanScopeKey(args),
    depth: requestedAiVaultSessionDepth(args)
  })
}

export function aiVaultLocalScanScopeKey(args?: AiVaultListArgs): string {
  const workspaceOwnerKey =
    args?.scopeOnly === true && args.scopeWorkspaceId
      ? {
          scopeWorkspaceId: args.scopeWorkspaceId,
          ...(args.scopeWorkspacePriorIds?.length
            ? { scopeWorkspacePriorIds: [...new Set(args.scopeWorkspacePriorIds)].sort() }
            : {}),
          ...(args.scopeWorkspaceSharesPath === true ? { scopeWorkspaceSharesPath: true } : {})
        }
      : {}
  return JSON.stringify({
    scopePaths: [...new Set(args?.scopePaths ?? [])].sort(),
    includeAntigravityIdeSessions: args?.includeAntigravityIdeSessions === true,
    // A scope-only result lacks the newest sessions elsewhere, so it never serves a full request.
    ...(args?.scopeOnly === true ? { scopeOnly: true } : {}),
    ...workspaceOwnerKey
  })
}
