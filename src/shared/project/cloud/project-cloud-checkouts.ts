// A multi-repo project on Orca Cloud (projects on Orca Cloud D8/P3): every GitHub repository clones into
// its own folder under the sandbox's project folder, which is then a plain folder of repos, as the
// project's folder is on this computer. Main names the folders in the create; the renderer registers the
// same folders as the project's members on the VM, so orcad makes each workspace one task folder (a
// worktree per repo, each repo's orca.yaml setup, a pull request per changed repo). Pure, so both agree.
import type { Repo } from '../../repository/repo-types'
import type { Project } from '../project-types'
import { ORCA_CLOUD_MAX_PROJECT_REPOS, projectMemberCloudRepo } from './project-cloud-link'

/** The sandbox's project folder (the control plane's PROJECT_ROOT). */
export const ORCA_CLOUD_PROJECT_ROOT = '/vercel/sandbox/project'

export type OrcaCloudProjectCheckout = {
  url: string
  fullName: string
  /** The member's base branch; absent: the repository's default branch. */
  ref?: string
  /** Folder under ORCA_CLOUD_PROJECT_ROOT: a plain name, unique without regard to case. */
  dir: string
  /** The project member it clones (this computer's member id): the composer keys per-member choices by it. */
  memberId: string
}

type RepoLookup = readonly Pick<Repo, 'id' | 'gitRemoteIdentity'>[]

/** More than one git member: the project is a task folder of repos wherever it runs. */
export function isMultiRepoProject(project: Pick<Project, 'members'> | null | undefined): boolean {
  return (project?.members ?? []).filter((member) => member.kind === 'git').length > 1
}

// The control plane's rule (project-repos.ts): no path, no leading dot, at most 64 characters.
function folderName(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replaceAll(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[.-]+/, '')
    .slice(0, 60)
    .replace(/[.-]+$/, '')
  return cleaned || fallback
}

/** A base branch as the clone takes it (`origin/main` -> `main`); null for anything else. */
function branchRef(base: string | null | undefined): string | null {
  const name = base?.replace(/^refs\/heads\//, '').replace(/^origin\//, '')
  return name && /^[A-Za-z0-9._/+@-]{1,255}$/.test(name) ? name : null
}

/**
 * One checkout per GitHub repository of a multi-repo project, in member order, each in its own folder
 * (the member's relative path, else its name). Null when the project isn't multi-repo, a member isn't on
 * GitHub, or it has more repositories than Cloud clones at boot.
 */
export function orcaCloudProjectCheckouts(
  project: Pick<Project, 'members'>,
  repos: RepoLookup
): OrcaCloudProjectCheckout[] | null {
  if (!isMultiRepoProject(project)) {
    return null
  }
  const checkouts: OrcaCloudProjectCheckout[] = []
  const seenRepos = new Set<string>()
  const usedDirs = new Set<string>()
  for (const member of project.members ?? []) {
    if (member.kind !== 'git') {
      continue
    }
    const repo = projectMemberCloudRepo(member, repos)
    if (!repo) {
      return null
    }
    if (seenRepos.has(repo.fullName)) {
      continue
    }
    seenRepos.add(repo.fullName)
    const base = folderName(
      member.relativePath ?? member.displayName,
      repo.fullName.split('/')[1] ?? 'repo'
    )
    let dir = base
    for (let suffix = 2; usedDirs.has(dir.toLowerCase()); suffix++) {
      dir = `${base}-${suffix}`
    }
    usedDirs.add(dir.toLowerCase())
    const ref = branchRef(repo.defaultBranch)
    checkouts.push({
      url: repo.url,
      fullName: repo.fullName,
      dir,
      memberId: member.id,
      ...(ref ? { ref } : {})
    })
  }
  return checkouts.length > 1 && checkouts.length <= ORCA_CLOUD_MAX_PROJECT_REPOS ? checkouts : null
}

/**
 * The project's id on a multi-repo sandbox. Not this computer's id: the VM's project has the VM's own
 * members (its clones), and projects with one id merge their members across hosts, which would hand this
 * computer's project the VM's paths. Every sandbox of the project shares it, so they list together.
 */
export function orcaCloudSandboxProjectId(projectId: string): string {
  return `orca-cloud:${projectId}`
}
