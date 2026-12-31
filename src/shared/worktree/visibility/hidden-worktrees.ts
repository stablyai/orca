/** The user hid this one workspace from the sidebar; its checkout, branch and sessions stay. */
export function isWorktreeHidden(worktree: { hiddenAt?: number | null }): boolean {
  return typeof worktree.hiddenAt === 'number'
}
