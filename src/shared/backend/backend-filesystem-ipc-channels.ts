/** Shared filesystem and Git IPC channel lists owned by the desktop backend. */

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

export const FILESYSTEM_SEARCH_CHANNELS = ['fs:listFiles', 'fs:cancelListFiles'] as const

export const FILESYSTEM_CONTENT_SEARCH_CHANNELS = ['fs:search', 'fs:cancelSearch'] as const

export const LOCAL_LOG_TAIL_CHANNELS = [
  'fs:readLocalLogTail',
  'fs:startLocalLogTail',
  'fs:stopLocalLogTail'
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

export const FILESYSTEM_DROP_CHANNELS = [
  'fs:prepareDroppedPaths',
  'fs:storeLocalChatImage'
] as const

/** Filesystem download channels kept on Electron main in backend mode (native save dialog + user-chosen path only; avoids extra chunk copies). */
export const FILESYSTEM_DOWNLOAD_CHANNELS = [
  'fs:downloadFile',
  'fs:saveDownloadedFile',
  'fs:startDownloadedFile',
  'fs:appendDownloadedFileChunk',
  'fs:finishDownloadedFile',
  'fs:cancelDownloadedFile'
] as const

/** Filesystem invoke channels intentionally owned by Electron main in backend mode. */
export const MAIN_OWNED_FILESYSTEM_IPC_INVOKE_CHANNELS = [...FILESYSTEM_DOWNLOAD_CHANNELS] as const

/** File mutations that must run once to completion even if their issuing window closes or reloads. */
export const BACKEND_FILESYSTEM_UNINTERRUPTED_WRITE_CHANNELS = [
  'fs:writeFile',
  'fs:writeFileBytes',
  'fs:deletePath',
  'fs:createFile',
  'fs:createDir',
  'fs:rename',
  'fs:copy',
  'fs:importExternalPaths'
] as const

/** All 15 local/WSL write, mutation, attachment upload, and dropped-path invoke channels. */
export const BACKEND_FILESYSTEM_WRITE_IPC_INVOKE_CHANNELS = [
  ...FILESYSTEM_WRITE_CHANNELS,
  ...FILESYSTEM_DROP_CHANNELS
] as const

/** All 20 local/WSL read, search, media preview grant, and log tail invoke channels. */
export const BACKEND_FILESYSTEM_READ_IPC_INVOKE_CHANNELS = [
  ...FILESYSTEM_READ_CHANNELS,
  ...FILESYSTEM_SEARCH_CHANNELS,
  ...FILESYSTEM_CONTENT_SEARCH_CHANNELS,
  ...LOCAL_LOG_TAIL_CHANNELS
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

/** All 51 local/WSL Git invoke channels owned by the desktop backend. */
export const BACKEND_GIT_IPC_INVOKE_CHANNELS = [
  ...FILESYSTEM_GIT_STATUS_CHANNELS,
  ...FILESYSTEM_GIT_HISTORY_CHANNELS,
  ...FILESYSTEM_GIT_AT_RISK_CHANNELS,
  ...FILESYSTEM_GIT_REBASE_CHANNELS,
  ...FILESYSTEM_GIT_ABORT_CHANNELS,
  ...FILESYSTEM_GIT_COMMIT_CHANNELS,
  ...FILESYSTEM_GIT_REMOTE_CHANNELS,
  ...FILESYSTEM_GIT_DIFF_CHANNELS,
  ...FILESYSTEM_GIT_INDEX_CHANNELS,
  ...FILESYSTEM_GIT_COMMIT_GENERATION_CHANNELS,
  ...FILESYSTEM_GIT_MODEL_DISCOVERY_CHANNELS,
  ...FILESYSTEM_GIT_PR_GENERATION_CHANNELS,
  ...FILESYSTEM_GIT_URL_CHANNELS
] as const

/** Filesystem invoke channels currently owned by the desktop backend (watchers, reads/search/log-tail, writes/uploads/drops, and Git). */
export const BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS = [
  ...FILESYSTEM_WATCHER_CHANNELS,
  ...FILE_WATCH_CHANNELS,
  ...BACKEND_FILESYSTEM_READ_IPC_INVOKE_CHANNELS,
  ...BACKEND_FILESYSTEM_WRITE_IPC_INVOKE_CHANNELS,
  ...BACKEND_GIT_IPC_INVOKE_CHANNELS
] as const

/** Sender-targeted filesystem push channels emitted by backend-owned watchers, log tails, and attachment uploads. */
export const BACKEND_FILESYSTEM_HOST_SEND_CHANNELS = [
  'fs:changed',
  'fs:watchPaused',
  'fs:fileChanged',
  'fs:localLogTailChanged',
  'agentSessionAttachment:uploadProgress'
] as const
