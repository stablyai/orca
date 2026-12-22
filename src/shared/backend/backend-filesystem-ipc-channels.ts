/** Shared filesystem, git, and watcher IPC channel groups; backend PRs enable groups incrementally. */

export const FILESYSTEM_WATCHER_CHANNELS = ['fs:watchWorktree', 'fs:unwatchWorktree'] as const

export const FILE_WATCH_CHANNELS = ['fs:watchFile', 'fs:unwatchFile'] as const

export const FILESYSTEM_READ_CHANNELS = [
  'fs:readFileChunk',
  'fs:readDir',
  'fs:readFile',
  'fs:readPreviewRange',
  'fs:grantRuntimeFilePreview',
  'fs:listMarkdownDocuments',
  'fs:stat',
  'fs:findSymlinkBelowRoot',
  'fs:resolveSymlinkedFiles',
  'fs:pathsExist',
  'fs:pathExists',
  'fs:saveConvertedImage',
  'fs:discardConvertedImages'
] as const

export const FILESYSTEM_WRITE_CHANNELS = [
  'fs:writeFile',
  'fs:writeFileBytes',
  'fs:deletePath',
  'fs:createFile',
  'fs:createDir',
  'fs:rename',
  'fs:copy',
  'fs:importExternalPaths',
  'fs:stageExternalPathsForRuntimeUpload',
  'fs:uploadExternalFileToRuntime',
  'fs:resolveDroppedPathsForAgent',
  'fs:uploadPathsToAgentSessionAttachments',
  'fs:abortAgentSessionAttachmentUpload'
] as const

export const FILESYSTEM_SEARCH_CHANNELS = ['fs:listFiles', 'fs:cancelListFiles'] as const

export const FILESYSTEM_CONTENT_SEARCH_CHANNELS = ['fs:search', 'fs:cancelSearch'] as const

export const LOCAL_LOG_TAIL_CHANNELS = [
  'fs:readLocalLogTail',
  'fs:startLocalLogTail',
  'fs:stopLocalLogTail'
] as const

export const FILESYSTEM_DOWNLOAD_CHANNELS = [
  'fs:downloadFile',
  'fs:saveDownloadedFile',
  'fs:startDownloadedFile',
  'fs:appendDownloadedFileChunk',
  'fs:finishDownloadedFile',
  'fs:cancelDownloadedFile'
] as const

export const FILESYSTEM_GIT_STATUS_CHANNELS = [
  'git:status',
  'git:cancelStatus',
  'git:setStatusUpstreamRefWatch',
  'git:submoduleStatus',
  'git:checkIgnored',
  'git:findHugeFoldersToIgnore',
  'git:appendGitignore',
  'git:conflictOperation',
  'git:mutationInFlight',
  'git:diff'
] as const

export const FILESYSTEM_GIT_HISTORY_CHANNELS = ['git:refs', 'git:history', 'git:blame'] as const

export const FILESYSTEM_GIT_AT_RISK_CHANNELS = [
  'git:atRiskLocalFiles',
  'git:cancelAtRiskLocalFiles'
] as const

export const FILESYSTEM_GIT_REBASE_CHANNELS = ['git:continueRebase', 'git:rebaseAutoStash'] as const

export const FILESYSTEM_GIT_ABORT_CHANNELS = ['git:abortMerge', 'git:abortRebase'] as const

export const FILESYSTEM_GIT_COMMIT_CHANNELS = [
  'git:createBranch',
  'git:sequencerAbort',
  'git:sequencerContinue',
  'git:cherryPick',
  'git:revert',
  'git:commit',
  'git:completeMerge'
] as const

export const FILESYSTEM_GIT_REMOTE_CHANNELS = [
  'git:branchCompare',
  'git:commitCompare',
  'git:upstreamStatus',
  'git:fetch',
  'git:syncFork',
  'git:push',
  'git:pull',
  'git:fastForward',
  'git:rebaseFromBase'
] as const

export const FILESYSTEM_GIT_DIFF_CHANNELS = ['git:branchDiff', 'git:commitDiff'] as const

export const FILESYSTEM_GIT_INDEX_CHANNELS = [
  'git:stage',
  'git:resolveConflict',
  'git:unstage',
  'git:discard',
  'git:bulkDiscard',
  'git:bulkStage',
  'git:bulkUnstage'
] as const

export const FILESYSTEM_GIT_COMMIT_GENERATION_CHANNELS = [
  'git:generateCommitMessage',
  'git:cancelGenerateCommitMessage'
] as const

export const FILESYSTEM_GIT_MODEL_DISCOVERY_CHANNELS = ['git:discoverCommitMessageModels'] as const

export const FILESYSTEM_GIT_PR_GENERATION_CHANNELS = [
  'git:generatePullRequestFields',
  'git:cancelGeneratePullRequestFields'
] as const

export const FILESYSTEM_GIT_URL_CHANNELS = ['git:remoteFileUrl', 'git:remoteCommitUrl'] as const

/** Filesystem invoke channels currently owned by the desktop backend (PR 1: root and file watches). */
export const BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS = [
  ...FILESYSTEM_WATCHER_CHANNELS,
  ...FILE_WATCH_CHANNELS
] as const

/** Sender-targeted filesystem push channels emitted by backend-owned watchers. */
export const BACKEND_FILESYSTEM_HOST_SEND_CHANNELS = [
  'fs:changed',
  'fs:watchPaused',
  'fs:fileChanged'
] as const
