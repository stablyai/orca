export const WORKSPACE_HANDOVER_RUNTIME_CAPABILITY = 'workspace.handover-recovery.v1' as const
export const ACTIVE_FOLDER_LINEAGE_RUNTIME_CAPABILITY =
  'workspace.active-folder-lineage.v1' as const
export const WORKSPACE_LINEAGE_POLICY_RUNTIME_CAPABILITY = 'workspace.lineage-policy.v1' as const

import { WORKSPACE_ATTACHMENT_RUNTIME_CAPABILITIES } from '../../workspace-attachments/workspace-attachment-capabilities'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../sidebar-list/feed/sidebar-inputs-switch'

export const WORKTREE_RENAME_ERROR_DISMISS_RUNTIME_CAPABILITY =
  'worktree.rename-error-dismiss.v1' as const

// Hosts serving worktree.autoName.{availability,retry,dismiss}; older hosts show the failure without actions.
export const WORKTREE_AUTO_NAME_ACTIONS_RUNTIME_CAPABILITY =
  'worktree.auto-name-actions.v1' as const

export const WORKTREE_OPEN_EXISTING_BRANCH_RUNTIME_CAPABILITY =
  'worktree.open-existing-branch.v1' as const
// Older hosts advertised V2 while still accepting the V1 wire value.
export const WORKTREE_OPEN_EXISTING_BRANCH_V2_RUNTIME_CAPABILITY =
  'worktree.open-existing-branch.v2' as const
export const WORKTREE_OPEN_EXISTING_BRANCH_V2_REQUEST_RUNTIME_CAPABILITY =
  'worktree.open-existing-branch.v2-request.v1' as const

export const PROJECT_HOST_SETUP_RUNTIME_CAPABILITY = 'project-host-setup.v1' as const
// Older hosts require a matching Git identity when importing an existing folder.
export const PROJECT_FOLDER_LINK_RUNTIME_CAPABILITY = 'project-host-setup.folder-link.v2' as const
// Why: older hosts strip `hostId` from setup update/delete and act on the first same-id twin.
export const PROJECT_HOST_SETUP_HOST_TARGET_RUNTIME_CAPABILITY =
  'project-host-setup.host-target.v1' as const
export const WORKSPACE_RUN_CONTEXT_RUNTIME_CAPABILITY = 'workspace-run-context.v1' as const
export const WORKTREE_PROVISIONED_ROOT_RUNTIME_CAPABILITY = 'worktree.provisioned-root.v1' as const
export const WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY =
  'worktree.linked-work-item-context.v1' as const
export const WORKTREE_GITHUB_PR_SUPPRESSION_RUNTIME_CAPABILITY =
  'worktree.github-pr-suppression.v1' as const
// Legacy clients cannot safely derive a branch name from a qualified ref selector.
export const REPO_SEARCH_QUALIFIED_REFS_RUNTIME_CAPABILITY =
  'repo.search-qualified-refs.v1' as const
// Clients that label full refs/heads|remotes selectors; older qualified-ref clients display refName raw.
export const REPO_SEARCH_CANONICAL_REFS_RUNTIME_CAPABILITY =
  'repo.search-canonical-refs.v1' as const
export const FOLDER_WORKSPACE_PATH_STATUS_RUNTIME_CAPABILITY =
  'folder-workspace.path-status.v1' as const
// Hosts whose folderWorkspace.update/delete honor `requireUniqueId`; older hosts edit the first twin and delete every row with the id.
export const FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY =
  'folder-workspace.unique-id-mutation.v1' as const
// Replay ambiguous creates only with advertised idempotency support; older hosts strip clientMutationId. status.worktreeCreateIdempotency supplies optional retention policy.
export const WORKTREE_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY =
  'worktree.create-idempotency.v1' as const
// Hosts that honor clientMutationReplayOnly on worktree.create, refusing unknown/expired keys instead of creating a duplicate.
export const WORKTREE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY =
  'worktree.create-replay-only.v1' as const
// Hosts whose create settings (nest, keep local main) are edited in place from Settings; clients stop sending theirs.
export const WORKTREE_CREATE_HOST_OWNED_SETTINGS_RUNTIME_CAPABILITY =
  'worktree.create.host-owned-settings.v1' as const
export const WORKTREE_REMOVE_HOST_QUALIFIED_RUNTIME_CAPABILITY =
  'worktree.remove-host-qualified.v1' as const
export const WORKTREE_REMOVE_BRANCH_POLICY_RUNTIME_CAPABILITY =
  'worktree.remove-branch-policy.v1' as const
// Hosts that honor `replyBeforeCallerStop` on worktree.rm and folderWorkspace.delete; older hosts
// strip it and stop the caller's own terminal before replying (#47665).
export const WORKTREE_REMOVE_REPLY_BEFORE_CALLER_STOP_RUNTIME_CAPABILITY =
  'worktree.remove-reply-before-caller-stop.v1' as const
// A failed running archive hook blocks deletion. This does not prove a hook was found: unreadable SSH orca.yaml is indistinguishable from absence (#20196).
// Advertise the gate so callers need not risk their checkout by probing a failure (#19334).
export const WORKTREE_ARCHIVE_FAILURE_BLOCKING_RUNTIME_CAPABILITY =
  'worktree.archive-failure-blocking.v1' as const
export const WORKTREE_VISIBILITY_DEFAULTS_RUNTIME_CAPABILITY =
  'worktree.visibility-defaults.v1' as const
export const WORKTREE_VISIBILITY_SOURCE_DEFAULTS_RUNTIME_CAPABILITY =
  'worktree.visibility-source-defaults.v1' as const
// Capable clients wait for deletion and display removing rows. Legacy clients receive acceptance early, so hosts hide those rows to avoid showing them as normal workspaces.
export const WORKTREE_BACKGROUND_REMOVAL_RUNTIME_CAPABILITY =
  'worktree.background-removal.v1' as const

// Hosts that record another owner's verified automation run on the workspaces it creates there.
export const WORKTREE_CLIENT_AUTOMATION_PROVENANCE_RUNTIME_CAPABILITY =
  'worktree.create.client-automation-provenance.v1' as const

export const WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY =
  'worktree.create-agent-options.v1' as const

// Hosts that save a parent from another Orca store; older hosts strip `crossStoreParent` and write no link.
export const WORKTREE_CROSS_STORE_LINEAGE_RUNTIME_CAPABILITY =
  'worktree.lineage.crossMachine' as const

export function supportsCrossStoreLineage(capabilities: readonly string[] | undefined): boolean {
  return capabilities?.includes(WORKTREE_CROSS_STORE_LINEAGE_RUNTIME_CAPABILITY) === true
}

/** Refuses before any request, so an older host never applies the rest of the change without its parent. */
export function assertCrossStoreLineageSupported(
  capabilities: readonly string[] | undefined,
  hostLabel: string
): void {
  if (!supportsCrossStoreLineage(capabilities)) {
    throw new Error(
      `Update Orca on ${hostLabel} to nest workspaces under a parent on another machine. Nothing was changed.`
    )
  }
}

// Hosts that accept a folder workspace as `worktree.set`'s parent; older hosts refuse it as not found.
export const WORKTREE_SET_FOLDER_PARENT_RUNTIME_CAPABILITY =
  'worktree.set.folder-parent.v1' as const

export function supportsFolderParent(capabilities: readonly string[] | undefined): boolean {
  return capabilities?.includes(WORKTREE_SET_FOLDER_PARENT_RUNTIME_CAPABILITY) === true
}

/** Refuses before any request, so an older host's "not found" never reads as a mistyped folder. */
export function assertFolderParentSetSupported(
  capabilities: readonly string[] | undefined,
  hostLabel: string
): void {
  if (!supportsFolderParent(capabilities)) {
    throw new Error(
      `Update Orca on ${hostLabel} to attach a worktree to a folder workspace. Nothing was changed.`
    )
  }
}

// Hosts whose selector RPCs accept `matchFolderWorkspaces`, letting path: and name: also match folder workspaces.
export const WORKSPACE_SELECTOR_FOLDER_MATCH_RUNTIME_CAPABILITY =
  'workspace-selector.folder-match.v1' as const

// Hosts that run an existing worktree's setup once the user approves that worktree's content.
export const WORKTREE_RUN_APPROVED_SETUP_RUNTIME_CAPABILITY =
  'worktree.run-approved-setup.v1' as const

// Hosts that run a folder project's setup and archive scripts when its workspaces are created and removed.
export const WORKTREE_FOLDER_SETUP_RUNTIME_CAPABILITY = 'worktree.folder-setup.v1' as const

// Hosts that support setup settings, trust and creation for project-group folder workspaces.
export const PROJECT_GROUP_FOLDER_SETUP_RUNTIME_CAPABILITY = 'projectGroup.folder-setup.v1' as const

// Setup-only hosts strip Archive delete options, so callers must check this separately.
export const PROJECT_GROUP_FOLDER_ARCHIVE_RUNTIME_CAPABILITY =
  'projectGroup.folder-archive.v1' as const

// Older hosts discard selectedGitMemberIds and create worktrees in every repository.
export const WORKTREE_CREATE_MEMBER_SELECTION_RUNTIME_CAPABILITY =
  'worktree.create.member-selection.v1' as const
// Hosts that honor branchIntent 'create-exact': the unsuffixed new branch, or a coded refusal.
export const WORKTREE_CREATE_EXACT_NAME_RUNTIME_CAPABILITY =
  'worktree.create.exact-name.v1' as const
// Hosts that publish worktreeRowsChanged (only while the sidebar feed is off), so a phone's workspace list polls worktree.ps only as a backstop.
export const WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY =
  'worktree.rows-changed-event.v1' as const

export const WORKTREE_RUNTIME_CAPABILITIES = [
  WORKSPACE_HANDOVER_RUNTIME_CAPABILITY,
  ACTIVE_FOLDER_LINEAGE_RUNTIME_CAPABILITY,
  WORKSPACE_LINEAGE_POLICY_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY,
  WORKTREE_RENAME_ERROR_DISMISS_RUNTIME_CAPABILITY,
  WORKTREE_AUTO_NAME_ACTIONS_RUNTIME_CAPABILITY,
  WORKTREE_OPEN_EXISTING_BRANCH_RUNTIME_CAPABILITY,
  WORKTREE_OPEN_EXISTING_BRANCH_V2_RUNTIME_CAPABILITY,
  WORKTREE_OPEN_EXISTING_BRANCH_V2_REQUEST_RUNTIME_CAPABILITY,
  PROJECT_HOST_SETUP_RUNTIME_CAPABILITY,
  PROJECT_FOLDER_LINK_RUNTIME_CAPABILITY,
  PROJECT_HOST_SETUP_HOST_TARGET_RUNTIME_CAPABILITY,
  WORKSPACE_RUN_CONTEXT_RUNTIME_CAPABILITY,
  WORKTREE_PROVISIONED_ROOT_RUNTIME_CAPABILITY,
  WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY,
  ...WORKSPACE_ATTACHMENT_RUNTIME_CAPABILITIES,
  WORKTREE_GITHUB_PR_SUPPRESSION_RUNTIME_CAPABILITY,
  REPO_SEARCH_QUALIFIED_REFS_RUNTIME_CAPABILITY,
  FOLDER_WORKSPACE_PATH_STATUS_RUNTIME_CAPABILITY,
  FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_HOST_OWNED_SETTINGS_RUNTIME_CAPABILITY,
  WORKTREE_ARCHIVE_FAILURE_BLOCKING_RUNTIME_CAPABILITY,
  WORKTREE_REMOVE_HOST_QUALIFIED_RUNTIME_CAPABILITY,
  WORKTREE_REMOVE_BRANCH_POLICY_RUNTIME_CAPABILITY,
  WORKTREE_REMOVE_REPLY_BEFORE_CALLER_STOP_RUNTIME_CAPABILITY,
  WORKTREE_VISIBILITY_DEFAULTS_RUNTIME_CAPABILITY,
  WORKTREE_VISIBILITY_SOURCE_DEFAULTS_RUNTIME_CAPABILITY,
  WORKTREE_CLIENT_AUTOMATION_PROVENANCE_RUNTIME_CAPABILITY,
  WORKTREE_CROSS_STORE_LINEAGE_RUNTIME_CAPABILITY,
  WORKTREE_SET_FOLDER_PARENT_RUNTIME_CAPABILITY,
  WORKSPACE_SELECTOR_FOLDER_MATCH_RUNTIME_CAPABILITY,
  WORKTREE_RUN_APPROVED_SETUP_RUNTIME_CAPABILITY,
  WORKTREE_FOLDER_SETUP_RUNTIME_CAPABILITY,
  PROJECT_GROUP_FOLDER_SETUP_RUNTIME_CAPABILITY,
  PROJECT_GROUP_FOLDER_ARCHIVE_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_EXACT_NAME_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_MEMBER_SELECTION_RUNTIME_CAPABILITY,
  ...(ORCA_SIDEBAR_INPUTS_IS_MAIN ? [] : [WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY])
] as const
