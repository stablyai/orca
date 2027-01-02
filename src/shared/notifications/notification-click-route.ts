import { getRepoIdFromWorktreeId } from '../worktree/id'
import { parsePaneKey } from '../workspace-layout/stable-pane-id'
import { chatPaneKeySessionId } from '../agent-session/view/chat-pane-address'

export type NotificationClickRoute = {
  worktreeId: string
  repoId: string | null
  paneKey: string | undefined
  paneTarget: ReturnType<typeof parsePaneKey>
  /** Structured chat keys have synthetic leaves; reveal their unified tab instead of a nonexistent PTY pane. */
  isChat: boolean
}

/** Where a notification click lands; null when it has nowhere to go. */
export function resolveNotificationClickRoute(
  worktreeId: string | undefined,
  paneKey: string | undefined,
  isChat: boolean
): NotificationClickRoute | null {
  if (!worktreeId) {
    return null
  }
  const paneTarget = paneKey ? parsePaneKey(paneKey) : null
  // Repo-less folder/floating workspaces still bind clicks through their pane target.
  const repoId = worktreeId.includes('::') ? getRepoIdFromWorktreeId(worktreeId) : null
  if (repoId === null && !paneTarget) {
    return null
  }
  return { worktreeId, repoId, paneKey, paneTarget, isChat }
}

/** Only chat targets: an item's `bot-item:` key also parses as a pane key but names no tab. */
export function resolveChatNoticeClickRoute(
  worktreeId: string | undefined,
  paneKey: string | undefined
): NotificationClickRoute | null {
  return paneKey && chatPaneKeySessionId(paneKey)
    ? resolveNotificationClickRoute(worktreeId, paneKey, true)
    : null
}
