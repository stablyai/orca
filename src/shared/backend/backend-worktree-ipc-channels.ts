export const WORKTREE_CREATE_CHANNELS = [
  'worktrees:create',
  'worktrees:runApprovedSetup',
  'worktrees:runSetupBeforeChat',
  'worktrees:adoptProvisionedRoot'
] as const
export const WORKTREE_PREFETCH_CHANNELS = ['worktrees:prefetchCreateBase'] as const
export const WORKTREE_REVIEW_BASE_CHANNELS = [
  'worktrees:resolvePrBase',
  'worktrees:resolveMrBase'
] as const
export const WORKTREE_REMOVAL_CHANNELS = [
  'worktrees:previewNestedRemoval',
  'worktrees:remove'
] as const
export const WORKTREE_SLEEP_CHANNELS = [
  'worktrees:sleep',
  'worktrees:sleepReopened',
  'worktrees:resumeSleptPane',
  'worktrees:retireStrandedSleepRecords'
] as const
export const WORKTREE_FORGET_CHANNELS = [
  'worktrees:forgetLocal',
  'worktrees:forceDeletePreservedBranch'
] as const
export const WORKTREE_BRANCH_AUTO_RENAME_RETRY_CHANNELS = [
  'worktrees:getBranchAutoRenameRetryAvailability',
  'worktrees:retryBranchAutoRename',
  'worktrees:waitBranchAutoRenameAttempt',
  'worktrees:dismissBranchAutoRename'
] as const
export const WORKTREE_HOST_CATALOG_CHANNELS = [
  'worktrees:listKnownForExecutionHost',
  'worktrees:listKnownLocal',
  'worktrees:forgetRemovedForExecutionHost'
] as const
export const WORKTREE_METADATA_CHANNELS = [
  'worktrees:updateMeta',
  'worktrees:listLineage',
  'worktrees:updateLineage',
  'worktrees:persistSortOrder',
  'worktrees:getBranchRenameFailureOutput'
] as const

export const WORKTREE_HANDLER_CHANNELS = [
  'worktrees:listRetiredNames',
  'worktrees:listDetected',
  ...WORKTREE_HOST_CATALOG_CHANNELS,
  'worktrees:cancelListDetected',
  'worktrees:scanStartingWslDistro',
  ...WORKTREE_CREATE_CHANNELS,
  ...WORKTREE_PREFETCH_CHANNELS,
  ...WORKTREE_REVIEW_BASE_CHANNELS,
  ...WORKTREE_REMOVAL_CHANNELS,
  ...WORKTREE_SLEEP_CHANNELS,
  ...WORKTREE_FORGET_CHANNELS,
  ...WORKTREE_METADATA_CHANNELS,
  ...WORKTREE_BRANCH_AUTO_RENAME_RETRY_CHANNELS
] as const

export const WORKSPACE_CLEANUP_IPC_CHANNELS = [
  'workspaceCleanup:scan',
  'workspaceCleanup:cancelScan',
  'workspaceCleanup:getCachedScan',
  'workspaceCleanup:dismiss',
  'workspaceCleanup:clearDismissals',
  'workspaceCleanup:beginRemovalSnapshotPruneBatch',
  'workspaceCleanup:recordRemovalSnapshotPrune',
  'workspaceCleanup:finishRemovalSnapshotPruneBatch'
] as const

export const WORKSPACE_SPACE_ANALYSIS_IPC_CHANNELS = [
  'workspaceSpace:analyze',
  'workspaceSpace:getCachedAnalysis',
  'workspaceSpace:cancel'
] as const

export const CATALOG_BROADCASTS = [
  'repos:changed',
  'sparsePresets:changed',
  'worktrees:changed',
  'worktrees:gitStatusMetadataChanged',
  'worktrees:headIdentitiesChanged',
  'worktrees:metadataSet',
  'worktrees:unreadChanged',
  'worktrees:diffCommentsChanged',
  'worktrees:branchAutoRenameAttempt',
  'createWorktree:progress',
  'workspaceCleanup:runFinished',
  'workspaceCleanup:codexHistorySizeChanged',
  'session:browser-history-edited'
] as const

export const REPO_CATALOG_IPC_INVOKE_CHANNELS = (
  [
    ['repos:list', 'repos:listWslMoved', 'repos:listHostCatalogSnapshots'],
    ['repos:add', 'repos:create', 'repos:update', 'repos:removeForHost'],
    ['repos:reorder', 'repos:reorderForHost', 'repos:isGitAvailable'],
    ['repos:clone', 'repos:checkCloneTarget', 'repos:cloneAbort'],
    ['repos:getDefaultCreateProjectParent', 'repos:getBaseRefDefault'],
    ['repos:searchBaseRefs', 'repos:searchBaseRefDetails'],
    ['projects:getMemberBaseRefDefault', 'projects:searchMemberBaseRefDetails'],
    ['projects:list', 'projects:create', 'projects:deleteStandalone', 'projects:update'],
    ['projects:getMultiRepoStatus', 'projects:getCompanionFileDiff', 'projects:probeMemberPath'],
    ['projects:listSecretBindings', 'projects:checkSecretsReadiness'],
    ['projects:setSecretBinding', 'projects:deleteSecretBinding'],
    ['projects:commitCompanionMember', 'projects:pushCompanionMember'],
    ['projectHostSetups:list', 'projectHostSetups:create', 'projectHostSetups:setupExistingFolder'],
    ['projectHostSetups:update', 'projectHostSetups:delete'],
    ['projectGroups:list', 'projectGroups:create', 'projectGroups:delete'],
    ['projectGroups:update', 'projectGroups:updateMany', 'projectGroups:moveProject'],
    ['projectGroups:scanNested', 'projectGroups:cancelNestedScan', 'projectGroups:importNested'],
    ['projectGroups:checkHooks', 'projectGroups:upgradeToMultiRepoProject'],
    ['folderWorkspaces:list', 'folderWorkspaces:get', 'folderWorkspaces:getPathStatus'],
    ['folderWorkspaces:create', 'folderWorkspaces:update', 'folderWorkspaces:delete'],
    ['sparsePresets:list', 'sparsePresets:save', 'sparsePresets:remove']
  ] as const
).flat()

export const BACKEND_CATALOG_EDIT_IPC_INVOKE_CHANNELS = [
  'worktrees:updateMeta',
  'worktrees:persistSortOrder',
  'repos:update',
  'repos:reorder',
  'repos:reorderForHost',
  'projects:update',
  'projectGroups:update',
  'projectGroups:updateMany',
  'projectGroups:moveProject',
  'folderWorkspaces:update',
  'sparsePresets:save',
  'sparsePresets:remove',
  'workspaceCleanup:dismiss',
  'workspaceCleanup:clearDismissals'
] as const

export const BACKEND_CATALOG_IPC_INVOKE_CHANNELS = [
  ...WORKTREE_HANDLER_CHANNELS,
  ...REPO_CATALOG_IPC_INVOKE_CHANNELS,
  ...WORKSPACE_CLEANUP_IPC_CHANNELS,
  ...WORKSPACE_SPACE_ANALYSIS_IPC_CHANNELS
] as const
