import type { ProjectMember, ProjectMemberKind } from '#shared/project/project-config-types'

/** `needs-tool`: this Mac can run containers after the user installs Apple's tool. */
export type ContainerHostSupport = 'ready' | 'needs-tool' | 'unsupported'

export type ContainerHostCreateResult = {
  environmentId: string
  /** The folder for new worktrees. */
  worktreeFolder: string
  /** Each repo or plain folder with its path in the container. */
  repos: { setupId: string; path: string; kind: ProjectMemberKind }[]
  /** The repos and folders in a project with several; each `sourcePath` is the path in the container. */
  members: ProjectMember[]
}
