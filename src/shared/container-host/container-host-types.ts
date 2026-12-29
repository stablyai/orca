export type ContainerHostCreateResult = {
  environmentId: string
  /** The folder for new worktrees. */
  worktreeFolder: string
  /** Each repo with its path in the container. */
  repos: { setupId: string; path: string }[]
}
