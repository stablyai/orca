import type { Bot } from '../core/bot-record-schemas'
import { BOT_NAME_MAX_LENGTH } from '../core/bot-record-schemas'
import type { BotChatTreeChat } from '../chat-tree/bot-chat-tree'
import { isBotGroupMemberSession } from '../groups/bot-group'
import {
  getConnectionExecutionHostId,
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import type { Project, ProjectHostSetup } from '../../project/project-types'
import type { Repo } from '../../repository/repo-types'
import type { Worktree } from '../../worktree/types'

/** True when `bot` acts as its bound Project's built-in Project Bot. */
export function isProjectOwnedBot(
  bot: Pick<Bot, 'projectId' | 'projectOwned'> | null | undefined
): boolean {
  return Boolean(bot?.projectOwned && bot.projectId?.trim())
}

/** Host-qualified key for coordinating a Project Bot across upper Bots and lower Projects. */
export function projectBotHostKey(bot: Pick<Bot, 'id'> & { hostId: ExecutionHostId }): string {
  return `${bot.hostId}|${bot.id}`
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

/** Bot execution host represented by a sidebar Project header. */
export function resolveHeaderProjectBotHostId(
  repo: Pick<Repo, 'connectionId' | 'executionHostId'>,
  headerHostId?: ExecutionHostId | null
): ExecutionHostId {
  if (headerHostId === LOCAL_EXECUTION_HOST_ID || headerHostId?.startsWith('runtime:')) {
    return headerHostId
  }
  return resolveProjectBotHostId(repo)
}

/** Picks the Project Bot represented under one Project header; host-scoped headers match only their host. */
export function findProjectBotForHeader<
  B extends Pick<Bot, 'id' | 'projectId' | 'projectOwned'> & { hostId: ExecutionHostId }
>(args: {
  bots: readonly B[]
  projectId: string | null | undefined
  repo: Pick<Repo, 'connectionId' | 'executionHostId'>
  headerHostId?: ExecutionHostId | null
  excludeKeys?: ReadonlySet<string>
}): B | null {
  const id = args.projectId?.trim()
  if (!id) {
    return null
  }
  const eligible = args.bots.filter(
    (bot) =>
      isProjectOwnedBot(bot) &&
      bot.projectId === id &&
      !(args.excludeKeys?.has(projectBotHostKey(bot)) ?? false)
  )
  if (eligible.length === 0) {
    return null
  }
  const targetHostId = resolveHeaderProjectBotHostId(args.repo, args.headerHostId)
  if (args.headerHostId) {
    return eligible.find((bot) => bot.hostId === targetHostId) ?? null
  }
  return findProjectBot(eligible, id, targetHostId)
}

/** Fallback representation estimate when WorktreeList is unmounted: only one preferred bot per visible project. */
export function computeRepresentedProjectBotKeys<
  B extends Pick<Bot, 'id' | 'projectId' | 'projectOwned'> & { hostId: ExecutionHostId }
>(args: {
  bots: readonly B[]
  projects: readonly Pick<Project, 'id' | 'sourceRepoIds' | 'members'>[]
  projectHostSetups: readonly Pick<ProjectHostSetup, 'projectId' | 'repoId'>[]
  repos: readonly Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>[]
  projectsGroupedByRepo: boolean
}): Set<string> {
  const represented = new Set<string>()
  if (!args.projectsGroupedByRepo || args.bots.length === 0 || args.repos.length === 0) {
    return represented
  }
  const seenProjects = new Set<string>()
  for (const repo of args.repos) {
    const projectId = findProjectIdForRepo(repo, args.projects, args.projectHostSetups)
    if (!projectId || seenProjects.has(projectId)) {
      continue
    }
    seenProjects.add(projectId)
    const bot = findProjectBotForHeader({
      bots: args.bots,
      projectId,
      repo,
      excludeKeys: represented
    })
    if (bot) {
      represented.add(projectBotHostKey(bot))
    }
  }
  return represented
}

/** Bots shown in the upper Bots sidebar: excludes only Project Bots represented under Projects. */
export function filterUpperSidebarBots<
  B extends Pick<Bot, 'id' | 'projectId' | 'projectOwned'> & { hostId: ExecutionHostId }
>(bots: readonly B[], representedProjectBotKeys: ReadonlySet<string>): B[] {
  if (representedProjectBotKeys.size === 0) {
    return [...bots]
  }
  return bots.filter(
    (bot) => !isProjectOwnedBot(bot) || !representedProjectBotKeys.has(projectBotHostKey(bot))
  )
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

/** Picks a unique default Project Bot name (`<project> Bot`) that differs from the bare project name. */
export function pickProjectBotName(
  projectName: string,
  existingBots: readonly Pick<Bot, 'name'>[]
): string {
  const taken = new Set(existingBots.map((bot) => bot.name.trim().toLowerCase()))
  const cleaned = projectName
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const rawBase = cleaned || 'Project'
  const endsWithBot = /\bbot$/i.test(rawBase)
  const defaultSuffix = endsWithBot ? '' : ' Bot'
  const primary =
    `${rawBase.slice(0, BOT_NAME_MAX_LENGTH - defaultSuffix.length).trim()}${defaultSuffix}`.trim() ||
    'Project Bot'
  if (!taken.has(primary.toLowerCase())) {
    return primary
  }
  const stem = endsWithBot
    ? rawBase
    : `${rawBase.slice(0, BOT_NAME_MAX_LENGTH - ' Bot'.length).trim()} Bot`
  for (let index = 2; index <= 999; index += 1) {
    const numbered = ` ${index}`
    const candidate = `${stem.slice(0, BOT_NAME_MAX_LENGTH - numbered.length).trim()}${numbered}`
    if (!taken.has(candidate.toLowerCase())) {
      return candidate
    }
  }
  return primary
}

/** Finds an existing bot on the same host to reuse or re-attach when enabling Project Bot for `projectId`. */
export function findReusableProjectBot<
  B extends Pick<Bot, 'id' | 'projectId' | 'projectOwned' | 'createdAt'>
>(bots: readonly B[], projectId: string | null | undefined): { bot: B; reattach: boolean } | null {
  const id = projectId?.trim()
  if (!id) {
    return null
  }
  const owned = bots.find((entry) => isProjectOwnedBot(entry) && entry.projectId === id)
  if (owned) {
    return { bot: owned, reattach: false }
  }
  const linked = bots
    .filter((entry) => entry.projectId === id)
    .toSorted((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  const firstLinked = linked[0]
  return firstLinked ? { bot: firstLinked, reattach: true } : null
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

/** Resolves the bound Project's primary worktree and repo for a Project Bot's right-sidebar panels or chat CWD/mentions. */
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
  /** When true, only matches repos whose execution host equals `bot.hostId` (excludes SSH repos for local bots). */
  sameHostOnly?: boolean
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
      if (args.sameHostOnly) {
        return candidates.filter((repo) => getRepoExecutionHostId(repo) === args.bot.hostId)
      }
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

export type ProjectBotWorkingDirectorySource = {
  bot: Pick<Bot, 'projectId' | 'projectOwned'> & { hostId?: ExecutionHostId }
  projects: readonly Pick<Project, 'id' | 'sourceRepoIds' | 'members'>[]
  projectHostSetups: readonly Pick<
    ProjectHostSetup,
    'projectId' | 'repoId' | 'hostId' | 'path' | 'connectionId' | 'executionHostId' | 'setupState'
  >[]
  repos: readonly Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>[]
  /** Execution host where the session runs (defaults to `bot.hostId` or local). Only checkouts on this host qualify. */
  hostId?: ExecutionHostId
}

/** Resolves a Project Bot's bound Project primary checkout/folder path on `hostId`, or null when unavailable on this host. */
export function resolveProjectBotWorkingDirectory(
  args: ProjectBotWorkingDirectorySource
): string | null {
  if (!isProjectOwnedBot(args.bot)) {
    return null
  }
  const project = args.projects.find((entry) => entry.id === args.bot.projectId) ?? null
  if (!project) {
    return null
  }
  const targetHost = args.hostId ?? args.bot.hostId ?? LOCAL_EXECUTION_HOST_ID
  const repoIds = collectProjectRepoIds(project, args.projectHostSetups, targetHost)
  for (const repoId of repoIds) {
    const repo = args.repos.find(
      (candidate) => candidate.id === repoId && getRepoExecutionHostId(candidate) === targetHost
    )
    const repoPath = repo?.path?.trim()
    if (repoPath) {
      return repoPath
    }
  }
  for (const setup of args.projectHostSetups) {
    if (
      setup.projectId !== project.id ||
      setup.setupState === 'error' ||
      setup.setupState === 'unsupported'
    ) {
      continue
    }
    const setupHost = setup.connectionId
      ? getConnectionExecutionHostId(setup.connectionId)
      : (setup.executionHostId ?? setup.hostId)
    if (setupHost !== targetHost) {
      continue
    }
    const setupPath = setup.path?.trim()
    if (setupPath) {
      return setupPath
    }
  }
  for (const member of project.members ?? []) {
    const sourcePath = member.sourcePath?.trim()
    if (!sourcePath) {
      continue
    }
    if (!member.sourceHostId || member.sourceHostId === targetHost) {
      return sourcePath
    }
  }
  return null
}

/** Filters out bots whose child worktrees must stay visible in Projects (represented Project Bots). */
export function filterSidebarHiddenWorktreeBots<
  B extends Pick<Bot, 'id' | 'projectId' | 'projectOwned'> & { hostId: ExecutionHostId }
>(bots: readonly B[], representedProjectBotKeys: ReadonlySet<string>): B[] {
  return filterUpperSidebarBots(bots, representedProjectBotKeys)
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

/** Resolves the Project Bot that owns a non-bot folder workspace (TaskFolder project binding or stamped botOwner). */
export function findProjectBotForFolderWorkspace<
  B extends Pick<Bot, 'id' | 'projectId' | 'projectOwned'> & { hostId: ExecutionHostId }
>(args: {
  folderWorkspace:
    | Pick<FolderWorkspace, 'projectId' | 'botOwner' | 'executionHostId'>
    | null
    | undefined
  bots: readonly B[]
}): B | null {
  const { folderWorkspace, bots } = args
  if (!folderWorkspace) {
    return null
  }
  const owner = folderWorkspace.botOwner
  if (owner && !owner.released) {
    const stamped = bots.find((bot) => isProjectOwnedBot(bot) && bot.id === owner.botId)
    if (stamped) {
      return stamped
    }
  }
  if (!folderWorkspace.projectId) {
    return null
  }
  const preferredHostId =
    folderWorkspace.executionHostId?.startsWith('runtime:') ||
    folderWorkspace.executionHostId === LOCAL_EXECUTION_HOST_ID
      ? folderWorkspace.executionHostId
      : undefined
  return findProjectBot(bots, folderWorkspace.projectId, preferredHostId)
}

export const PROJECT_BOT_SIDEBAR_SUBCHATS = {
  maxIdle: 5,
  windowMs: 48 * 60 * 60 * 1000
} as const

function subChatPriority(chat: Pick<BotChatTreeChat, 'live' | 'unread' | 'unseen'>): number {
  if (chat.live === 'needs-you') {
    return 0
  }
  if (chat.live === 'replying') {
    return 1
  }
  if (chat.unread || chat.unseen) {
    return 2
  }
  return 3
}

/** Selects active/recent non-Home, non-group sub-chats of a Project Bot to surface under its Project header. */
export function selectProjectBotSidebarSubChats<C extends BotChatTreeChat>(
  chats: readonly C[],
  options: {
    now: number
    activeChatId?: string | null
    windowMs?: number
    maxIdle?: number
  }
): C[] {
  const windowMs = options.windowMs ?? PROJECT_BOT_SIDEBAR_SUBCHATS.windowMs
  const maxIdle = options.maxIdle ?? PROJECT_BOT_SIDEBAR_SUBCHATS.maxIdle
  const pinned: C[] = []
  const recentIdle: C[] = []

  for (const chat of chats) {
    if (
      chat.origin === 'home' ||
      chat.homeOf !== undefined ||
      chat.closed ||
      isBotGroupMemberSession(chat.chatId)
    ) {
      continue
    }
    const isPinned =
      chat.live !== 'idle' ||
      chat.unread ||
      chat.unseen === true ||
      chat.tab === true ||
      chat.running.length > 0 ||
      (options.activeChatId !== undefined &&
        options.activeChatId !== null &&
        (chat.chatId === options.activeChatId || chat.liveSessionId === options.activeChatId))
    if (isPinned) {
      pinned.push(chat)
    } else if (options.now - chat.lastActiveAt <= windowMs) {
      recentIdle.push(chat)
    }
  }

  const compare = (a: C, b: C): number =>
    subChatPriority(a) - subChatPriority(b) ||
    b.lastActiveAt - a.lastActiveAt ||
    a.chatId.localeCompare(b.chatId)

  pinned.sort(compare)
  recentIdle.sort(compare)
  return [...pinned, ...recentIdle.slice(0, maxIdle)]
}
