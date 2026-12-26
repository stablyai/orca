export const WSL_MOVE_STAYED_WORKSPACES_CHANNEL = 'wslMove:stayedWorkspaces'

/** What of a workspace that stayed at a move its host doesn't show, or shows only later. */
export type WslMoveStayedWorkspace = {
  environmentId: string
  /** As the host names the workspace. */
  worktreeId: string
  distro: string
  /**
   * Why some tabs are still on this computer. `host-has-tabs`: the host takes them at a later start,
   * once its workspace has none; `not-taken`: it left them out, refused or didn't answer.
   */
  tabsKept?: 'folder-missing' | 'host-outdated' | 'host-has-tabs' | 'not-taken'
  /** Unsaved texts wait with those tabs. */
  textKept?: boolean
  /** Its unsaved texts went over; windows read them as they start. */
  textOpensAtNextStart?: boolean
  /** Its terminal tabs went over in this run, without what they printed. */
  outputKept?: boolean
  /** Its chats stay in the sidebar's list of moved projects. */
  chatsKept?: boolean
}
