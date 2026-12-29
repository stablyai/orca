import type { ProjectMember, ProjectMemberKind } from '#shared/project/project-config-types'

export type ContainerHostCreateResult = {
  environmentId: string
  /** The folder for new worktrees. */
  worktreeFolder: string
  /** Each repo or plain folder with its path in the container. */
  repos: { setupId: string; path: string; kind: ProjectMemberKind }[]
  /** The repos and folders in a project with several; each `sourcePath` is the path in the container. */
  members: ProjectMember[]
}
