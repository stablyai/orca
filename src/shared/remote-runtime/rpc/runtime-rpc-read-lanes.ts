import { GIT_NETWORK_RPC_METHODS } from '../../git/commands/git-write-rpc-timeout'

// Network sync and scans can wait without holding up an interactive request.
export function isLongWaitRuntimeMethod(method: string): boolean {
  return (
    method === 'worktree.rm' ||
    method === 'agentSession.modelCatalog' ||
    method === 'usage.call' ||
    method === 'aiVault.listSessions' ||
    GIT_NETWORK_RPC_METHODS.has(method)
  )
}

// What a pane waits on before it can paint: a slow commit, search or create must not hold it.
export function isTerminalAttachRuntimeMethod(method: string): boolean {
  return (
    method === 'session.tabs.activate' ||
    method === 'session.tabs.list' ||
    method === 'terminal.resolvePane' ||
    method === 'agentSession.history'
  )
}

// Opening a bot item must not wait behind slow foreground calls or starve terminal attach.
export function isBotItemShowRuntimeMethod(method: string): boolean {
  return method === 'bots.items.owner.show'
}

export type LimitedRead = 'preview' | 'picture' | 'cloud' | undefined

export function limitedRead(method: string, chatImage = false): LimitedRead {
  switch (method) {
    case 'bots.github.state':
    case 'bots.slack.state':
    case 'bots.discord.state':
    case 'bots.linear.state':
      return 'cloud'
    case 'files.readPreview':
    case 'files.readTerminalArtifactPreview':
    case 'agentSessionAttachment.read':
      return chatImage ? 'picture' : 'preview'
    case 'files.readDocPreview':
    case 'files.readTerminalArtifact':
      return 'preview'
    default:
      return undefined
  }
}

// Keep half the slots for interactive requests. Previews also serve editor opens and
// pre-save checks, so neither cloud polls nor chat pictures may occupy the entire read allowance.
export class RuntimeReadBudget {
  private active = 0
  private cloud = 0
  private pictures = 0
  private readonly limit: number

  constructor(concurrency: number) {
    this.limit = Math.max(1, Math.floor(concurrency / 2))
  }

  allows(read: LimitedRead): boolean {
    return (
      !read ||
      (this.active < this.limit &&
        (read !== 'cloud' || this.cloud < 2) &&
        (read !== 'picture' || this.pictures < Math.max(1, this.limit - 1)))
    )
  }

  count(read: LimitedRead, delta: 1 | -1): void {
    if (read) {
      this.active += delta
      if (read === 'cloud') {
        this.cloud += delta
      } else if (read === 'picture') {
        this.pictures += delta
      }
    }
  }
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

export function isBackgroundRuntimeMethod(method: string): boolean {
  return (
    method === 'hostedReview.forBranch' ||
    method === 'github.prForBranch' ||
    method === 'github.listWorkItems' ||
    method === 'github.listWorkItemsBatch' ||
    method === 'github.countWorkItems' ||
    method === 'git.status' ||
    method === 'git.history' ||
    method === 'git.conflictOperation' ||
    method === 'git.branchCompare' ||
    method === 'git.upstreamStatus' ||
    method === 'worktree.prefetchCreateBase'
  )
}
