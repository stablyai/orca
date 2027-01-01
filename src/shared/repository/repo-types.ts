import type { DictationTerm } from '../speech/dictation/dictation-dictionary'
import type { RepoIcon } from './appearance/repo-icon'
import type { GhAccountBinding } from '../github/accounts/account-binding'
import type { GitHubRepositoryIdentity } from '../github/repositories/repository-identity'
import type { RepoHookSettings } from '../workspace-setup/orca-yaml-hook-types'
import type { GitRemoteIdentity } from '../git/remotes/git-remote-identity'
import type { RepoSourceControlAiOverrides } from '../source-control/ai/settings/source-control-ai-settings-types'
import type { RepoProjectHostSetupMethod } from '../project/project-types'
import type { JiraProjectReference } from '../jira/jira-project-reference'
import type { OrcadRetainedMarker } from '../remote-runtime/orcad-lifecycle/orcad-retained-marker'
import type { EditorFormatter } from '../editor/formatting/editor-formatter'
import type { AgentWorkspaceTrustDecision } from '../agent-launch/permissions/agent-workspace-trust-decision'
import type { RepoWorkspaceCleanupPolicy } from '../workspace-cleanup/workspace-cleanup-policy'

export type RepoKind = 'git' | 'folder'

/** Version control of a folder project; Git projects use `kind: 'git'` instead. */
export type RepoVcs = 'perforce'

/** The fields a repo update may change to say what kind of project it is. */
export type RepoKindField = 'kind' | 'vcs'

/** Explicit choices survive remote-topology changes; absent/auto uses upstream when present, otherwise origin.
 * Explicit upstream falls back to origin with a toast if that remote vanishes. */
export const ISSUE_SOURCE_PREFERENCES = ['auto', 'upstream', 'origin'] as const
export type IssueSourcePreference = (typeof ISSUE_SOURCE_PREFERENCES)[number]

export const EXTERNAL_WORKTREE_VISIBILITIES = ['hide', 'show'] as const
export type ExternalWorktreeVisibility = (typeof EXTERNAL_WORKTREE_VISIBILITIES)[number]

export const FORK_SYNC_MODES = ['ask', 'safe-auto', 'off'] as const
export type ForkSyncMode = (typeof FORK_SYNC_MODES)[number]

export type BuiltInWorktreeVisibilitySourceId = 'claude' | 'gsd'

export type CustomWorktreeVisibilitySource = {
  id: string
  rootPath: string
}

export type WorktreeVisibilitySourcePreferences = {
  builtIn?: Partial<Record<BuiltInWorktreeVisibilitySourceId, ExternalWorktreeVisibility>>
  custom?: Record<string, ExternalWorktreeVisibility>
}

export type WorktreeVisibilityDefaults = {
  /** Default for worktrees outside a recognized source. */
  external?: ExternalWorktreeVisibility
  /** Host-owned roots applied to every repository on that host. */
  customSources?: CustomWorktreeVisibilitySource[]
  /** Defaults for built-in and host-owned custom sources. */
  sourcePreferences?: WorktreeVisibilitySourcePreferences
}

export type Repo = {
  id: string
  path: string
  displayName: string
  badgeColor: string
  repoIcon?: RepoIcon | null
  /** Fork parent; same-name forks use its avatar, renamed forks keep their own. Absent means non-fork or unresolved. */
  upstream?: GitHubRepositoryIdentity | null
  addedAt: number
  kind?: RepoKind
  /** 'perforce' makes a folder project a Perforce project: its workspaces are Perforce copies on
   *  their own streams. Kept on a folder project so Orca builds without Perforce support still treat
   *  it as a plain folder rather than as Git. */
  vcs?: RepoVcs
  /** Older clients may still hold workspaces from this registration's Git catalog. */
  hadGitWorktreeCatalog?: true
  /** The user asked for a folder project here, so the Git upgrade poller leaves it alone. */
  keepFolderKind?: true
  /** Git root proven during folder upgrade; keeps the original checkout locator stable. */
  folderUpgradeGitRootPath?: string
  gitUsername?: string
  worktreeBaseRef?: string
  /** Optional repo-scoped workspace root override. Relative paths resolve from `path`. */
  worktreeBasePath?: string
  hookSettings?: RepoHookSettings
  editorFormatter?: EditorFormatter
  /** SSH target ID for remote repos. null/undefined = local. */
  connectionId?: string | null
  /** Runtime-host repos otherwise resemble local repos (connectionId: null); retain their explicit execution owner. */
  executionHostId?: 'local' | `ssh:${string}` | `runtime:${string}` | null
  /** Absent means auto; writers omit on creation for persisted-record compatibility. */
  issueSourcePreference?: IssueSourcePreference
  /** Host-owned Jira project default; users can override it in each composer. */
  defaultJiraProject?: JiraProjectReference | null
  /** Bind host/login only; resolve a short-lived gh token at spawn and inject into that child’s environment. */
  ghAccount?: GhAccountBinding
  /** Controls Orca's fork-default-branch sync offer for repos with upstream metadata. */
  forkSyncMode?: ForkSyncMode
  /** Whether Orca pre-trusts this repo's worktrees for agents. Absent means undecided: desktop launches ask once. */
  agentWorkspaceTrust?: AgentWorkspaceTrustDecision
  /** Canonical identity for the repo remote Orca should use for provider-level grouping. */
  gitRemoteIdentity?: GitRemoteIdentity | null
  /** Controls whether worktrees Orca did not create appear in the sidebar. */
  externalWorktreeVisibility?: ExternalWorktreeVisibility
  /** True when the repo predates hidden-by-default external worktrees. */
  externalWorktreeVisibilityLegacy?: boolean
  /** One-shot guard for the optional existing-user visibility prompt. */
  externalWorktreeVisibilityPromptDismissedAt?: number
  /** Hidden external worktree paths acknowledged by Keep hidden on the inbox. */
  externalWorktreeInboxBaselinePaths?: string[]
  /** External worktree paths explicitly imported while global visibility stays hide. */
  importedExternalWorktreePaths?: string[]
  /** Worktree paths removed from Orca without deleting their files; hidden until re-imported. */
  forgottenWorktreePaths?: string[]
  /** Opt-in repo policy for coding-agent scratch worktrees; absent means hide. */
  agentWorktreeVisibility?: ExternalWorktreeVisibility
  /** User-defined roots classified independently from ordinary external worktrees. */
  customWorktreeVisibilitySources?: CustomWorktreeVisibilitySource[]
  /** Per-source visibility; absent built-ins inherit the legacy agent policy. */
  worktreeVisibilitySourcePreferences?: WorktreeVisibilitySourcePreferences
  /** User permanently opted out of the new-external-worktree inbox for this repo. */
  externalWorktreeDiscoverySuppressedAt?: number
  /** When the user hid this host's copy of the project from the sidebar; view-only, nothing stops. */
  hiddenAt?: number
  /** Relative paths to APFS-clone on macOS when possible, otherwise symlink, into new worktrees. Absent/empty creates none. */
  symlinkPaths?: string[]
  /** Durable sidebar-only repo organization. Execution remains repo-scoped. */
  projectGroupId?: string | null
  /** User-authored ordering inside the project group or ungrouped bucket. */
  projectGroupOrder?: number
  /** Repo-specific source-control AI overrides. Missing fields inherit global settings. */
  sourceControlAi?: RepoSourceControlAiOverrides
  /** Project override of the host's cleanup rules; absent inherits them. */
  workspaceCleanupPolicy?: RepoWorkspaceCleanupPolicy
  /** Transitional source for ProjectHostSetup.setupMethod while Repo remains compatibility storage. */
  projectHostSetupMethod?: RepoProjectHostSetupMethod
  /** Explicit project membership on both hosts, independent of later checkout kind or Git remotes. */
  linkedFolderProjectId?: string
  /** Local row a WSL host now owns, kept for a downgrade; set only by the mover's retention pass. */
  orcadRetained?: OrcadRetainedMarker
  /** Dictation terms used only in this repo, kept in Orca (on the repo's host), never in the checkout. */
  dictationTerms?: DictationTerm[]
  /** Browser profile new tabs in this repo use, on the repo's own host. Absent follows the Browser setting. */
  browserProfileId?: string
}

/** Shared IPC shape for repos:getBaseRefDefault across main/preload/renderer; remoteCount avoids a second hint lookup. */
export type BaseRefDefaultResult = {
  defaultBaseRef: string | null
  remoteCount: number
  /** This stopped (or unverifiable) WSL distro refused the read; re-ask once it runs. */
  refusedWslDistro?: string
  /** Set with `refusedWslDistro`: whether WSL said it is stopped or gave no answer. Older hosts omit it. */
  refusedWslDistroState?: 'stopped' | 'unverifiable'
}

export type BaseRefSearchResult = {
  refName: string
  localBranchName: string
}
