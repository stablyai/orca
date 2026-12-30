import type { z } from 'zod'
import {
  EXTERNAL_WORKTREE_VISIBILITIES,
  FORK_SYNC_MODES,
  ISSUE_SOURCE_PREFERENCES,
  type Repo
} from '../../repository/repo-types'
import type { RepoUpdate as RepoUpdateParams } from './repo-params'
import {
  SETUP_AGENT_STARTUP_POLICIES,
  type HookSettingsChange
} from '../../workspace-setup/orca-yaml-hook-types'
import {
  HOOK_COMMAND_SOURCE_POLICIES,
  ImportedSetupSchema,
  SETUP_RUN_POLICIES
} from '../../workspace-setup/hooks/workspace-hook-settings-schema'
import type { ExternalWorktreeImportBase } from '../../worktree/visibility/external-worktree-inbox'
import { sanitizeAgentWorkspaceTrustDecision } from '../../agent-launch/permissions/agent-workspace-trust-decision'
import { editorFormatterSchema } from '../../editor/formatting/editor-formatter'
import { normalizeGhAccountBinding } from '../../github/accounts/account-binding'
import { normalizeRepoAgentAccountId } from '../../agent-accounts/agent-account-pin'
import { normalizeJiraProjectReference } from '../../jira/jira-project-reference'
import { normalizeRepoSourceControlAiOverrides } from '../../source-control/ai/settings/source-control-ai-repo-settings'
import { normalizeDictationTerms } from '../../speech/dictation/dictation-dictionary'
import {
  normalizeCustomWorktreeVisibilitySources,
  normalizeWorktreeVisibilitySourcePreferences
} from '../../worktree/visibility/visibility-sources'
import { normalizeRepoBadgeColor } from '../../repository/appearance/repo-badge-color'
import { sanitizeRepoIcon } from '../../repository/appearance/repo-icon'

type RepoUpdateField = keyof z.infer<typeof RepoUpdateParams>['updates']

type RepoUpdateValues = Repo & ExternalWorktreeImportBase & HookSettingsChange

type ClearedByNull =
  | 'projectGroupOrder'
  | 'externalWorktreeVisibility'
  | 'agentWorktreeVisibility'
  | 'sourceControlAi'
  | 'workspaceCleanupPolicy'
  | 'externalWorktreeDiscoverySuppressedAt'
  | 'hiddenAt'
  | 'ghAccount'
  | 'browserProfileId'
  | 'claudeAccountId'
  | 'codexAccountId'

/** The fields of the `repo.update` contract; a new one there must be typed and checked here. */
export type RepoUpdate = {
  [K in RepoUpdateField]?: RepoUpdateValues[K] | (K extends ClearedByNull ? null : never)
}

const DROP = Symbol('drop')
type FieldCheck = (value: unknown) => unknown

/** Drops a value the normalizer rejects, and `undefined`, which must not clear the saved one. */
export const dropUnless =
  (normalize: FieldCheck): FieldCheck =>
  (value) => {
    const normalized = value === undefined ? undefined : normalize(value)
    return normalized === undefined ? DROP : normalized
  }

/** Like `dropUnless`, but `undefined` clears the saved value. */
const clearable =
  (normalize: FieldCheck): FieldCheck =>
  (value) =>
    value === undefined ? undefined : dropUnless(normalize)(value)

const orNull =
  (normalize: FieldCheck): FieldCheck =>
  (value) =>
    value === null ? null : normalize(value)

const oneOf =
  (allowed: readonly string[]): FieldCheck =>
  (value) =>
    allowed.find((entry) => entry === value)

const string: FieldCheck = (value) => (typeof value === 'string' ? value : undefined)

const finiteNumber: FieldCheck = (value) => (Number.isFinite(value) ? value : undefined)

const stringList: FieldCheck = (value) =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string') ? value : undefined

export function sanitizeRepoUpstream(value: unknown): Repo['upstream'] | undefined {
  if (value === null) {
    return null
  }
  if (!value || typeof value !== 'object') {
    return undefined
  }
  const candidate = value as { owner?: unknown; repo?: unknown; host?: unknown }
  const owner = typeof candidate.owner === 'string' ? candidate.owner.trim() : ''
  const repo = typeof candidate.repo === 'string' ? candidate.repo.trim() : ''
  if (!owner || !repo) {
    return undefined
  }
  // Preserve upstream host identity to distinguish GHES forks from same-named github.com repos.
  const host = typeof candidate.host === 'string' ? candidate.host.trim() : ''
  return host ? { owner, repo, host } : { owner, repo }
}

/** `null`: not checked here, because the store resolves it against the saved row or takes it as is. */
export const REPO_UPDATE_CHECKS = {
  displayName: null,
  badgeColor: dropUnless((value) => normalizeRepoBadgeColor(value) ?? undefined),
  repoIcon: dropUnless(sanitizeRepoIcon),
  upstream: dropUnless(sanitizeRepoUpstream),
  hookSettings: null,
  setupRunPolicy: dropUnless(oneOf(SETUP_RUN_POLICIES)),
  setupAgentStartupPolicy: dropUnless(oneOf(SETUP_AGENT_STARTUP_POLICIES)),
  commandSourcePolicy: dropUnless(oneOf(HOOK_COMMAND_SOURCE_POLICIES)),
  setupScript: dropUnless(string),
  archiveScript: dropUnless(string),
  importedSetup: dropUnless((value) => ImportedSetupSchema.safeParse(value).data),
  // Throws, so the whole update is refused.
  editorFormatter: clearable((value) => editorFormatterSchema.parse(value)),
  worktreeBaseRef: (value) => (value === null ? undefined : clearable(string)(value)),
  worktreeBasePath: (value) =>
    typeof value === 'string' ? value.trim() || undefined : clearable(string)(value),
  kind: null,
  symlinkPaths: clearable(stringList),
  dictationTerms: dropUnless(normalizeDictationTerms),
  issueSourcePreference: clearable(oneOf(ISSUE_SOURCE_PREFERENCES)),
  defaultJiraProject: dropUnless(normalizeJiraProjectReference),
  ghAccount: clearable(orNull((value) => normalizeGhAccountBinding(value) ?? undefined)),
  claudeAccountId: dropUnless(normalizeRepoAgentAccountId),
  codexAccountId: dropUnless(normalizeRepoAgentAccountId),
  forkSyncMode: dropUnless(oneOf(FORK_SYNC_MODES)),
  agentWorkspaceTrust: dropUnless(sanitizeAgentWorkspaceTrustDecision),
  externalWorktreeVisibility: clearable(orNull(oneOf(EXTERNAL_WORKTREE_VISIBILITIES))),
  externalWorktreeVisibilityPromptDismissedAt: clearable(finiteNumber),
  externalWorktreeInboxBaselinePaths: clearable(stringList),
  importedExternalWorktreePaths: clearable(stringList),
  importedExternalWorktreePathsBase: clearable(stringList),
  forgottenWorktreePathsRestore: clearable(stringList),
  agentWorktreeVisibility: clearable(orNull(oneOf(EXTERNAL_WORKTREE_VISIBILITIES))),
  customWorktreeVisibilitySources: dropUnless(normalizeCustomWorktreeVisibilitySources),
  worktreeVisibilitySourcePreferences: dropUnless(normalizeWorktreeVisibilitySourcePreferences),
  externalWorktreeDiscoverySuppressedAt: clearable(orNull(finiteNumber)),
  hiddenAt: clearable(orNull(finiteNumber)),
  projectGroupId: null,
  browserProfileId: clearable(
    orNull((value) => (typeof value === 'string' && value.trim() ? value : undefined))
  ),
  projectGroupOrder: null,
  sourceControlAi: clearable(orNull(normalizeRepoSourceControlAiOverrides)),
  workspaceCleanupPolicy: null
} satisfies Record<keyof RepoUpdate, FieldCheck | null>

/** Drops malformed fields one by one, so the rest of the update still applies. */
export function sanitizeRepoUpdate<T extends object>(
  updates: T,
  checks: Readonly<Record<string, FieldCheck | null>> = REPO_UPDATE_CHECKS
): T {
  const sanitized = { ...updates }
  for (const [key, check] of Object.entries(checks)) {
    if (!check || !(key in sanitized)) {
      continue
    }
    const value = check(Reflect.get(sanitized, key))
    if (value === DROP) {
      Reflect.deleteProperty(sanitized, key)
    } else {
      Reflect.set(sanitized, key, value)
    }
  }
  return sanitized
}
