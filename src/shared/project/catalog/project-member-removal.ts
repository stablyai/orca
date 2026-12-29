import { getRepoExecutionHostId } from '../../execution-host/execution-host'
import type { Repo } from '../../repository/repo-types'
import type { Project, ProjectHostSetup } from '../project-types'

type ProjectMemberLink = { setup: ProjectHostSetup; project: Project; memberRepoId: string }

/** Only a different checkout on this host can lose a member when a row goes away. */
export function projectMemberLinks(
  projects: readonly Project[],
  setups: readonly ProjectHostSetup[]
): ProjectMemberLink[] {
  const byId = new Map(projects.map((project) => [project.id, project]))
  const links: ProjectMemberLink[] = []
  for (const setup of setups) {
    const project = byId.get(setup.projectId)
    // A planned setup can outlive the last checkout, with no workspace or Settings entry.
    if (!setup.repoId || !project?.members) {
      continue
    }
    for (const member of project.members) {
      if (member.repoId && member.repoId !== setup.repoId) {
        links.push({ setup, project, memberRepoId: member.repoId })
      }
    }
  }
  return links
}

export function findProjectUsingRepo(
  repo: Repo,
  projects: readonly Project[],
  setups: readonly ProjectHostSetup[]
): Project | undefined {
  const hostId = getRepoExecutionHostId(repo)
  return projectMemberLinks(projects, setups).find(
    (link) => link.setup.hostId === hostId && link.memberRepoId === repo.id
  )?.project
}
