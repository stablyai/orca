import type { Bot } from '../core/bot-record-schemas'
import { BOT_NAME_MAX_LENGTH } from '../core/bot-record-schemas'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { Project, ProjectHostSetup } from '../../project/project-types'
import type { Repo } from '../../repository/repo-types'
import type { Worktree } from '../../worktree/types'

/** True when `bot` acts as its bound Project's built-in Project Bot. */
export function isProjectOwnedBot(
  bot: Pick<Bot, 'projectId' | 'projectOwned'> | null | undefined
): boolean {
  return Boolean(bot?.projectOwned && bot.projectId?.trim())
}

/** Resolves the Project id that owns `repo` via host setups, project members, or sourceRepoIds. */
export function findProjectIdForRepo(
  repo: Pick<Repo, 'id'> | null | undefined,
  projects: readonly Pick<Project, 'id' | 'sourceRepoIds' | 'members'>[],
  projectHostSetups: readonly Pick<ProjectHostSetup, 'projectId' | 'repoId'>[]
): string | null {
  if (!repo) {
    return null
  }
  const bySetup = projectHostSetups.find((setup) => setup.repoId === repo.id)?.projectId
  if (bySetup && projects.some((project) => project.id === bySetup)) {
    return bySetup
  }
  return (
    projects.find(
      (project) =>
        project.sourceRepoIds.includes(repo.id) ||
        (project.members?.some((member) => member.repoId === repo.id) ?? false)
    )?.id ?? null
  )
}

/** Finds the Project Bot owned by `projectId`, preferring `hostId` (or local) when multiple hosts carry one. */
export function findProjectBot<
  B extends Pick<Bot, 'id' | 'projectId' | 'projectOwned'> & { hostId: ExecutionHostId }
>(bots: readonly B[], projectId: string | null | undefined, hostId?: ExecutionHostId): B | null {
  const id = projectId?.trim()
  if (!id) {
    return null
  }
  const matches = bots.filter((bot) => isProjectOwnedBot(bot) && bot.projectId === id)
  if (matches.length === 0) {
    return null
  }
  if (hostId) {
    const exact = matches.find((bot) => bot.hostId === hostId)
    if (exact) {
      return exact
    }
  }
  return matches.find((bot) => bot.hostId === LOCAL_EXECUTION_HOST_ID) ?? matches[0] ?? null
}

/** Bots shown in the upper Bots sidebar: excludes Project Bots whose Project is currently listed under Projects. */
export function filterUpperSidebarBots<B extends Pick<Bot, 'projectId' | 'projectOwned'>>(
  bots: readonly B[],
  availableProjectIds: ReadonlySet<string>,
  projectsGroupedByRepo: boolean
): B[] {
  if (!projectsGroupedByRepo || availableProjectIds.size === 0) {
    return [...bots]
  }
  return bots.filter((bot) => !isProjectOwnedBot(bot) || !availableProjectIds.has(bot.projectId!))
}

/** Host that can run a Project Bot for `repo` (paired runtime for runtime-owned repos, else this computer). */
export function resolveProjectBotHostId(
  repo: Pick<Repo, 'connectionId' | 'executionHostId'>
): ExecutionHostId {
  const repoHostId = getRepoExecutionHostId(repo)
  if (repoHostId.startsWith('runtime:')) {
    return repoHostId
  }
  return LOCAL_EXECUTION_HOST_ID
}

/** Picks a unique bot name derived from `projectName` that does not collide with `existingBots`. */
export function pickProjectBotName(
  projectName: string,
  existingBots: readonly Pick<Bot, 'name'>[]
): string {
  const taken = new Set(existingBots.map((bot) => bot.name.trim().toLowerCase()))
  const cleaned = projectName
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const base = (cleaned || 'Project').slice(0, BOT_NAME_MAX_LENGTH).trim() || 'Project'
  if (!taken.has(base.toLowerCase())) {
    return base
  }
  const suffix = ' Bot'
  const withSuffix = `${base.slice(0, BOT_NAME_MAX_LENGTH - suffix.length).trim()}${suffix}`
  if (!taken.has(withSuffix.toLowerCase())) {
    return withSuffix
  }
  for (let index = 2; index <= 999; index += 1) {
    const numbered = ` Bot ${index}`
    const candidate = `${base.slice(0, BOT_NAME_MAX_LENGTH - numbered.length).trim()}${numbered}`
    if (!taken.has(candidate.toLowerCase())) {
      return candidate
    }
  }
  return withSuffix
}

/** Collects repo IDs belonging to `project` in priority order (host setups on `preferredHostId`, members, sourceRepoIds, remaining setups). */
export function collectProjectRepoIds(
  project: Pick<Project, 'id' | 'sourceRepoIds' | 'members'>,
  projectHostSetups: readonly Pick<ProjectHostSetup, 'projectId' | 'repoId' | 'hostId'>[],
  preferredHostId?: ExecutionHostId
): string[] {
  const ordered: string[] = []
  const seen = new Set<string>()
  const add = (repoId: string | undefined): void => {
    const trimmed = repoId?.trim()
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      ordered.push(trimmed)
    }
  }
  if (preferredHostId) {
    for (const setup of projectHostSetups) {
      if (setup.projectId === project.id && setup.hostId === preferredHostId) {
        add(setup.repoId)
      }
    }
  }
  for (const member of project.members ?? []) {
    add(member.repoId)
  }
  for (const repoId of project.sourceRepoIds) {
    add(repoId)
  }
  for (const setup of projectHostSetups) {
    if (setup.projectId === project.id) {
      add(setup.repoId)
    }
  }
  return ordered
}

export type ProjectBotPrimaryWorktree<
  P extends Pick<Project, 'id' | 'sourceRepoIds' | 'members'> = Project,
  R extends Pick<Repo, 'id' | 'connectionId' | 'executionHostId'> = Repo,
  W extends Pick<Worktree, 'id' | 'repoId' | 'hostId' | 'isMainWorktree' | 'isArchived'> = Worktree
> = {
  project: P
  repo: R
  worktree: W
}

/** Resolves the bound Project's primary worktree and repo for a Project Bot's right-sidebar panels. */
export function resolveProjectBotPrimaryWorktree<
  P extends Pick<Project, 'id' | 'sourceRepoIds' | 'members'>,
  R extends Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>,
  W extends Pick<Worktree, 'id' | 'repoId' | 'hostId' | 'isMainWorktree' | 'isArchived'>
>(args: {
  bot: Pick<Bot, 'projectId' | 'projectOwned'> & { hostId: ExecutionHostId }
  projects: readonly P[]
  projectHostSetups: readonly Pick<ProjectHostSetup, 'projectId' | 'repoId' | 'hostId'>[]
  repos: readonly R[]
  worktreesByRepo: Readonly<Record<string, readonly W[]>>
}): ProjectBotPrimaryWorktree<P, R, W> | null {
  if (!isProjectOwnedBot(args.bot)) {
    return null
  }
  const project = args.projects.find((entry) => entry.id === args.bot.projectId) ?? null
  if (!project) {
    return null
  }
  const repoIds = collectProjectRepoIds(project, args.projectHostSetups, args.bot.hostId)
  const matchedRepos = repoIds
    .flatMap((repoId) => {
      const candidates = args.repos.filter((repo) => repo.id === repoId)
      const preferred = candidates.find((repo) => resolveProjectBotHostId(repo) === args.bot.hostId)
      return preferred ? [preferred] : candidates
    })
    .filter((repo, index, all) => all.indexOf(repo) === index)

  for (const repo of matchedRepos) {
    const worktrees = (args.worktreesByRepo[repo.id] ?? []).filter((wt) => !wt.isArchived)
    const primary =
      worktrees.find(
        (wt) =>
          wt.isMainWorktree &&
          (wt.hostId ?? getRepoExecutionHostId(repo)) === getRepoExecutionHostId(repo)
      ) ??
      worktrees.find((wt) => wt.isMainWorktree) ??
      worktrees[0]
    if (primary) {
      return { project, repo, worktree: primary }
    }
  }
  return null
}

/** Resolves the Project Bot that owns `worktree` (either stamped as its worker or belonging to its Project). */
export function findProjectBotForWorktree<
  B extends Pick<Bot, 'id' | 'projectId' | 'projectOwned'> & { hostId: ExecutionHostId }
>(args: {
  worktree: Pick<Worktree, 'id' | 'repoId' | 'hostId' | 'botOwner'> | null | undefined
  repo: Pick<Repo, 'id' | 'connectionId' | 'executionHostId'> | null | undefined
  bots: readonly B[]
  projects: readonly Pick<Project, 'id' | 'sourceRepoIds' | 'members'>[]
  projectHostSetups: readonly Pick<ProjectHostSetup, 'projectId' | 'repoId'>[]
}): B | null {
  const { worktree, repo, bots, projects, projectHostSetups } = args
  if (!worktree) {
    return null
  }
  const owner = worktree.botOwner
  if (owner && !owner.released) {
    const stamped = bots.find((bot) => isProjectOwnedBot(bot) && bot.id === owner.botId)
    if (stamped) {
      return stamped
    }
  }
  const projectId = findProjectIdForRepo(
    repo ?? { id: worktree.repoId },
    projects,
    projectHostSetups
  )
  if (!projectId) {
    return null
  }
  const preferredHostId = repo ? resolveProjectBotHostId(repo) : undefined
  return findProjectBot(bots, projectId, preferredHostId)
}
