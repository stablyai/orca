import { GIT_NETWORK_RPC_METHODS } from '../../git/commands/git-write-rpc-timeout'

const BACKGROUND_RUNTIME_METHODS = new Set([
  'hostedReview.forBranch',
  'github.prForBranch',
  'github.listWorkItems',
  'github.countWorkItems',
  'git.status',
  'git.history',
  'git.conflictOperation',
  'git.branchCompare',
  'git.upstreamStatus',
  'worktree.prefetchCreateBase',
  'files.pathsExist',
  'files.hostPathsExist'
])

const LONG_WAIT_RUNTIME_METHODS = new Set([
  'worktree.rm',
  'agentSession.modelCatalog',
  'usage.call',
  'aiVault.listSessions',
  'bots.slack.state',
  'bots.discord.state',
  'bots.linear.state',
  'bots.github.state'
])

const BULK_READ_RUNTIME_METHODS = new Set([
  'files.readChunk',
  'files.readPreview',
  'files.readDocPreview',
  'files.readDocPreviewChunk',
  'files.readChatImage',
  'files.readTerminalArtifact',
  'files.readTerminalArtifactPreview',
  'files.readTerminalArtifactChunk',
  'agentSessionAttachment.readTextChunk',
  'agentSession.readVisualImage'
])

export function isBackgroundRuntimeMethod(method: string): boolean {
  return BACKGROUND_RUNTIME_METHODS.has(method)
}

export function isTimedPRRead(method: string, params: unknown): boolean {
  return (
    method === 'github.prForBranch' &&
    typeof params === 'object' &&
    params !== null &&
    'reason' in params &&
    params.reason === 'swr' &&
    !('userRefresh' in params && params.userRefresh === true)
  )
}

// Slow worktree removal, git network sync, external connector cloud polls, model listing, usage
// and session-history scans get a separate lane so foreground refresh/send slots remain free;
// background slots belong to status.
export function isLongWaitRuntimeMethod(method: string): boolean {
  return LONG_WAIT_RUNTIME_METHODS.has(method) || GIT_NETWORK_RPC_METHODS.has(method)
}

// Byte-range reads, previews and terminal artifacts are bulk: large media/files must not hold
// foreground chat, terminal or workspace slots.
export function isBulkReadRuntimeMethod(method: string): boolean {
  return BULK_READ_RUNTIME_METHODS.has(method)
}

// A streamed page's frame acks pace its frames: slow calls must not hold them and starve the stream.
export function isStreamControlRuntimeMethod(method: string): boolean {
  return method === 'browser.screencast.ack'
}
