export type ProjectTreeSettings = {
  /** Experimental: the sidebar as a tree of project cards, each with its Chats and Worktrees. */
  experimentalProjectTree?: boolean
}

export function isProjectTreeOn(settings: ProjectTreeSettings | null | undefined): boolean {
  return settings?.experimentalProjectTree === true
}

/** Whether the sidebar lists each project's Chats: the project tree while grouped by project (the default). */
export function showsProjectChats(
  settings: ProjectTreeSettings | null | undefined,
  groupBy: string | undefined
): boolean {
  return isProjectTreeOn(settings) && (groupBy === undefined || groupBy === 'repo')
}
