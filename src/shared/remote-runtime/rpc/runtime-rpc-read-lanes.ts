import { GIT_NETWORK_RPC_METHODS } from '../../git/commands/git-write-rpc-timeout'

// Cloud polls, network sync and scans can wait without holding up an interactive request.
export function isLongWaitRuntimeMethod(method: string): boolean {
  return (
    method === 'worktree.rm' ||
    method === 'agentSession.modelCatalog' ||
    method === 'bots.github.state' ||
    method === 'bots.slack.state' ||
    method === 'bots.discord.state' ||
    method === 'bots.linear.state' ||
    method === 'usage.call' ||
    method === 'aiVault.listSessions' ||
    GIT_NETWORK_RPC_METHODS.has(method)
  )
}

// Some previews also serve editor opens and save checks. Keep their concurrency separate
// from both chat history and the smaller pool for streaming downloads.
export function isWholeFileRead(method: string): boolean {
  return (
    method === 'files.readPreview' ||
    method === 'files.readDocPreview' ||
    method === 'files.readTerminalArtifact' ||
    method === 'files.readTerminalArtifactPreview' ||
    method === 'agentSessionAttachment.read'
  )
}

// Byte-range reads (media, paged files, downloads) are bulk: a playing video must not hold terminal or workspace slots.
export function isBulkReadRuntimeMethod(method: string): boolean {
  return (
    method === 'files.readChunk' ||
    method === 'files.readDocPreviewChunk' ||
    method === 'files.readTerminalArtifactChunk' ||
    method === 'agentSessionAttachment.readTextChunk' ||
    method === 'agentSession.readVisualImage'
  )
}
