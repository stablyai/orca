/** `needs-tool`: this Mac can run containers after the user installs Apple's tool. */
export type ContainerHostSupport = 'ready' | 'needs-tool' | 'unsupported'

export type ContainerHostCreateResult = {
  /** The record that deletes the container together with its workspace. */
  runtimeId: string
  environmentId: string
  /** The repo or folder on the server of the container. */
  repoId: string
}

/** Only a label for the VM list. A user recipe can have the same id. */
export const CONTAINER_RECIPE_ID = 'orca-container'

/** Also the name of the folder for the worktrees of the container. */
export const CONTAINER_NAME_PREFIX = 'orca-ws-'

/** The id of a container record is its name. Orca makes the ids of recipe VMs too: `orca-<uuid>`. */
export function isContainerRuntime(runtime: { id: string }): boolean {
  return runtime.id.startsWith(CONTAINER_NAME_PREFIX)
}

const CONTAINER_WORKTREE_PATH = new RegExp(`[/\\\\]${CONTAINER_NAME_PREFIX}[0-9a-f]{12}[/\\\\]`)

export function isContainerWorktreePath(path: string): boolean {
  return CONTAINER_WORKTREE_PATH.test(path)
}
