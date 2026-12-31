import type { Project } from '../project-types'
import type { Repo } from '../../repository/repo-types'
import {
  getLocalHostRepo,
  getReposById,
  mergeProjectCompatibilityProject,
  projectWithLocalHostRepoDisplayName
} from './project-compatibility-merge'

/** Another computer's Windows/WSL choice must not replace this one's; unset is a choice too. */
export function dropRemoteRuntimePreference(
  existing: Project | undefined,
  reply: Project,
  reposById: ReadonlyMap<string, readonly Repo[]>
): Project {
  if (
    !existing ||
    (existing.localWindowsRuntimePreference === undefined && !getLocalHostRepo(existing, reposById))
  ) {
    return reply
  }
  const project = { ...reply }
  delete project.localWindowsRuntimePreference
  return project
}

// Why: a host's setup response carries only that host's name and repos; keep the local checkout's name and other hosts' ownership.
export function upsertProjectFromHostReply(
  projects: readonly Project[],
  reply: Project,
  repos: readonly Repo[],
  target: { kind: 'local' | 'environment' }
): Project[] {
  const reposById = getReposById(repos)
  const existing = projects.find((entry) => entry.id === reply.id)
  const project =
    target.kind === 'local' ? reply : dropRemoteRuntimePreference(existing, reply, reposById)
  const next = projectWithLocalHostRepoDisplayName(
    existing ? mergeProjectCompatibilityProject(existing, project) : project,
    reposById
  )
  return existing
    ? projects.map((entry) => (entry.id === project.id ? next : entry))
    : [...projects, next]
}
