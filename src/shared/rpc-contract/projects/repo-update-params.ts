import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { normalizeRepoSourceControlAiOverrides } from '../../source-control/ai/settings/source-control-ai-repo-settings'
import { normalizeRepoBadgeColor } from '../../repository/appearance/repo-badge-color'
import {
  EXTERNAL_WORKTREE_VISIBILITIES,
  FORK_SYNC_MODES,
  ISSUE_SOURCE_PREFERENCES
} from '../../repository/repo-types'
import {
  hookSettingsChangeFields,
  ImportedSetupSchema
} from '../../workspace-setup/hooks/workspace-hook-settings-schema'
import { AGENT_WORKSPACE_TRUST_DECISIONS } from '../../agent-launch/permissions/agent-workspace-trust-decision'
import { sanitizeRepoIcon } from '../../repository/appearance/repo-icon'
import { normalizeGhAccountBinding } from '../../github/accounts/account-binding'
import { normalizeJiraProjectReference } from '../../jira/jira-project-reference'
import { normalizeRepoAgentAccounts } from '../../claude/project-claude-account-preference'
import {
  normalizeCustomWorktreeVisibilitySources,
  normalizeWorktreeVisibilitySourcePreferences
} from '../../worktree/visibility/visibility-sources'
import { OptionalFiniteNumber, OptionalString } from '../rpc-param-primitives'
import { editorFormatterSchema } from '../../editor/formatting/editor-formatter'
import { normalizeDictationTerms } from '../../speech/dictation/dictation-dictionary'
import { RepoWorkspaceCleanupPolicyParam } from '../workspace-cleanup/workspace-cleanup-policy-params'

export const RepoSourceControlAiOverrides = lazyZodSchema(() =>
  z
    .unknown()
    .optional()
    .transform((value) =>
      value === undefined
        ? undefined
        : value === null
          ? null
          : normalizeRepoSourceControlAiOverrides(value)
    )
)

export const RepoBadgeColor = lazyZodSchema(() =>
  z
    .unknown()
    .optional()
    .transform((value) =>
      value === undefined ? undefined : (normalizeRepoBadgeColor(value) ?? undefined)
    )
)

export const RepoUpstream = lazyZodSchema(() =>
  z
    .object({
      owner: z.string().min(1),
      repo: z.string().min(1)
    })
    .nullable()
    .optional()
)

// Infer the return type: an explicit ZodObject annotation erases named update fields into an open record.
export function createRepoUpdateSchema<T extends Readonly<Record<string, z.ZodType>>>(
  selectorFields: T
) {
  return z.object({
    ...selectorFields,
    updates: z.object({
      displayName: OptionalString,
      badgeColor: RepoBadgeColor,
      repoIcon: z
        .unknown()
        .transform((value) => sanitizeRepoIcon(value))
        .optional(),
      upstream: RepoUpstream,
      hookSettings: z.unknown().optional(),
      // Change only these hook settings on the row as saved now; older hosts strip them and change nothing.
      ...hookSettingsChangeFields(),
      importedSetup: ImportedSetupSchema.optional(),
      editorFormatter: editorFormatterSchema.optional(),
      worktreeBaseRef: OptionalString,
      worktreeBasePath: OptionalString,
      kind: z.enum(['git', 'folder']).optional(),
      symlinkPaths: z.array(z.string()).optional(),
      dictationTerms: z.unknown().transform(normalizeDictationTerms).optional(),
      issueSourcePreference: z.enum(ISSUE_SOURCE_PREFERENCES).optional(),
      defaultJiraProject: z.unknown().optional().transform(normalizeJiraProjectReference),
      ghAccount: z
        .unknown()
        .optional()
        .transform((value) => {
          if (value === undefined) {
            return undefined
          }
          if (value === null) {
            return null
          }
          // Why: malformed bindings must omit the key (IPC deletes); never clear via undefined.
          return normalizeGhAccountBinding(value) ?? undefined
        }),
      agentAccounts: z
        .unknown()
        .optional()
        .transform((value) => {
          if (value === undefined) {
            return undefined
          }
          if (value === null) {
            return null
          }
          return normalizeRepoAgentAccounts(value) ?? undefined
        }),
      forkSyncMode: z.enum(FORK_SYNC_MODES).optional(),
      agentWorkspaceTrust: z.enum(AGENT_WORKSPACE_TRUST_DECISIONS).optional(),
      externalWorktreeVisibility: z.enum(EXTERNAL_WORKTREE_VISIBILITIES).nullable().optional(),
      externalWorktreeVisibilityPromptDismissedAt: z.number().finite().optional(),
      externalWorktreeInboxBaselinePaths: z.array(z.string()).optional(),
      importedExternalWorktreePaths: z.array(z.string()).optional(),
      importedExternalWorktreePathsBase: z.array(z.string()).optional(),
      forgottenWorktreePathsRestore: z.array(z.string()).optional(),
      agentWorktreeVisibility: z.enum(EXTERNAL_WORKTREE_VISIBILITIES).nullable().optional(),
      customWorktreeVisibilitySources: z
        .unknown()
        .transform((value) => normalizeCustomWorktreeVisibilitySources(value))
        .optional(),
      worktreeVisibilitySourcePreferences: z
        .unknown()
        .transform((value) => normalizeWorktreeVisibilitySourcePreferences(value))
        .optional(),
      externalWorktreeDiscoverySuppressedAt: z.number().finite().nullable().optional(),
      hiddenAt: z.number().finite().nullable().optional(),
      projectGroupId: OptionalString.nullable().optional(),
      browserProfileId: OptionalString.nullable().optional(),
      projectGroupOrder: OptionalFiniteNumber.nullable().optional(),
      sourceControlAi: RepoSourceControlAiOverrides,
      workspaceCleanupPolicy: RepoWorkspaceCleanupPolicyParam.optional()
    })
  })
}

/** JSON drops undefined, so a host would read a cleared worktree location ("Use global") or base
 * branch ("Use primary") as no change; send null for either. */
export function repoUpdateForRuntimeRpc(updates: object): Record<string, unknown> {
  return {
    ...updates,
    ...('worktreeBasePath' in updates && updates.worktreeBasePath === undefined
      ? { worktreeBasePath: null }
      : {}),
    ...('worktreeBaseRef' in updates && updates.worktreeBaseRef === undefined
      ? { worktreeBaseRef: null }
      : {})
  }
}
