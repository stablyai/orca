// Folder Projects a bot links to its one Home Chat: portable references on its record, resolved
// folders on the host that answers, and the workspace selector a worker can run in without a checkout.
import * as z from 'zod'
import { normalizeRuntimePathForComparison } from '../../file-access/cross-platform-path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { ProjectMemberKind } from '../../project/project-config-types'
import type { Project, ProjectHostSetup } from '../../project/project-types'
import { isFolderRepo } from '../../repository/repo-kind'
import type { Repo } from '../../repository/repo-types'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { composeWorktreeId } from '../../worktree/id'

export const BOT_MAX_LINKED_PROJECTS = 20
const BOT_MAX_LINKED_PROJECT_FOLDERS = 50
const MAX_PROJECT_ID_LENGTH = 256
const MAX_NAME_LENGTH = 200
const MAX_PATH_LENGTH = 4096

const noControlCharacters = (value: string): boolean => !/\p{Cc}/u.test(value)
const BotProjectIdSchema = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .min(1)
    .max(MAX_PROJECT_ID_LENGTH)
    .refine(noControlCharacters, 'Project ids cannot contain control characters')
)
const BotProjectNameSchema = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(MAX_NAME_LENGTH)
    .refine(noControlCharacters, 'Project names cannot contain control characters')
)
const BotProjectPathSchema = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(MAX_PATH_LENGTH)
    .refine(noControlCharacters, 'Project paths cannot contain control characters')
)

const BotLinkedProjectFolderSchema = lazyZodSchema(() =>
  z.object({
    path: BotProjectPathSchema,
    displayName: BotProjectNameSchema.optional()
  })
)

/** A linked Folder Project as saved in a bot's portable definition. Folders are hints for showing an
 *  unresolved link and for relinking; the host resolves live folders from the registered project. */
export const BotLinkedProjectSchema = lazyZodSchema(() =>
  z.object({
    projectId: BotProjectIdSchema,
    displayName: BotProjectNameSchema,
    folders: z.array(BotLinkedProjectFolderSchema).max(BOT_MAX_LINKED_PROJECT_FOLDERS).optional()
  })
)

export const BotLinkedProjectListSchema = lazyZodSchema(() =>
  z.array(BotLinkedProjectSchema).max(BOT_MAX_LINKED_PROJECTS).transform(normalizeBotLinkedProjects)
)

type BotLinkedProjectFolder = z.infer<typeof BotLinkedProjectFolderSchema>
export type BotLinkedProject = z.infer<typeof BotLinkedProjectSchema>

/** Drops duplicates and normalizes what a saved bot record or restored definition carries. */
export function normalizeBotLinkedProjects(
  entries: readonly BotLinkedProject[]
): BotLinkedProject[] {
  const seen = new Set<string>()
  const result: BotLinkedProject[] = []
  for (const entry of entries) {
    if (seen.has(entry.projectId)) {
      continue
    }
    seen.add(entry.projectId)
    const folders: BotLinkedProjectFolder[] = []
    const seenFolders = new Set<string>()
    for (const folder of entry.folders ?? []) {
      const key = normalizeRuntimePathForComparison(folder.path)
      if (seenFolders.has(key)) {
        continue
      }
      seenFolders.add(key)
      folders.push(
        folder.displayName
          ? { path: folder.path, displayName: folder.displayName }
          : { path: folder.path }
      )
    }
    result.push({
      projectId: entry.projectId,
      displayName: entry.displayName,
      ...(folders.length > 0 ? { folders } : {})
    })
  }
  return result.slice(0, BOT_MAX_LINKED_PROJECTS)
}

export type BotLinkedProjectCatalog = {
  projects: readonly Project[]
  repos: readonly Repo[]
  projectHostSetups?: readonly ProjectHostSetup[]
}

type BotLinkedProjectFolderView = {
  path: string
  displayName: string
  repoId: string | null
  hostId: ExecutionHostId
  kind: ProjectMemberKind
  /** Exact `worker-start --worktree` selector for an existing folder workspace; null otherwise. */
  workspaceSelector: string | null
}

export type BotLinkedProjectView = {
  projectId: string
  displayName: string
  status: 'linked' | 'unresolved'
  folders: BotLinkedProjectFolderView[]
  /** Paths saved when the link was made, shown when the project is not registered on this host. */
  savedFolders: BotLinkedProjectFolder[]
}

const pathBasename = (value: string): string =>
  value
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .filter(Boolean)
    .at(-1) ?? value

/** A registered project whose own folders are plain folders rather than Git worktrees. */
export function isFolderProject(
  project: Pick<Project, 'kind' | 'members' | 'sourceRepoIds'>,
  repos: readonly Repo[]
): boolean {
  if (project.kind === 'folder') {
    return true
  }
  const members = project.members ?? []
  if (members.length > 0) {
    return members.every((member) => member.kind === 'folder')
  }
  if (project.sourceRepoIds.length === 0) {
    return false
  }
  const byId = new Map<string, Repo[]>()
  for (const repo of repos) {
    const list = byId.get(repo.id)
    if (list) {
      list.push(repo)
    } else {
      byId.set(repo.id, [repo])
    }
  }
  return project.sourceRepoIds.every((repoId) => {
    const matches = byId.get(repoId) ?? []
    return matches.length > 0 && matches.every((repo) => isFolderRepo(repo))
  })
}

/** A project's repository ids (members, source repos and host setups) without duplicates. */
export function projectRepoIds(
  project: Project,
  catalog: Pick<BotLinkedProjectCatalog, 'projectHostSetups'>
): string[] {
  const seen = new Set<string>()
  const add = (repoId: string | null | undefined): void => {
    if (repoId && !seen.has(repoId)) {
      seen.add(repoId)
    }
  }
  for (const member of project.members ?? []) {
    add(member.repoId)
  }
  for (const repoId of project.sourceRepoIds) {
    add(repoId)
  }
  for (const setup of catalog.projectHostSetups ?? []) {
    if (setup.projectId === project.id) {
      add(setup.repoId)
    }
  }
  return [...seen]
}

/** Resolves a Folder Project's folders from its members, host setups and registered folder repos.
 *  Passing hostId keeps only that host's registrations. */
export function resolveProjectFolders(
  project: Project,
  catalog: BotLinkedProjectCatalog,
  hostId?: ExecutionHostId
): BotLinkedProjectFolderView[] {
  const reposById = new Map<string, Repo[]>()
  for (const repo of catalog.repos) {
    const list = reposById.get(repo.id)
    if (list) {
      list.push(repo)
    } else {
      reposById.set(repo.id, [repo])
    }
  }
  const reposFor = (repoId: string | undefined, wantedHost?: ExecutionHostId): Repo[] => {
    if (!repoId) {
      return []
    }
    const matches = reposById.get(repoId) ?? []
    return wantedHost
      ? matches.filter((repo) => getRepoExecutionHostId(repo) === wantedHost)
      : matches
  }
  const found = new Map<string, BotLinkedProjectFolderView>()
  const add = (input: {
    path: string | undefined
    displayName?: string
    repo?: Repo
    repoId?: string | null
    hostId?: ExecutionHostId
    kind: ProjectMemberKind
  }): void => {
    const path = input.path?.trim()
    if (!path) {
      return
    }
    const repo = input.repo
    const folderHost =
      input.hostId ?? (repo ? getRepoExecutionHostId(repo) : LOCAL_EXECUTION_HOST_ID)
    if (hostId && folderHost !== hostId) {
      return
    }
    const normalizedPath = normalizeRuntimePathForComparison(path)
    const key = `${folderHost}\u0000${normalizedPath}`
    const workspaceSelector =
      repo &&
      getRepoExecutionHostId(repo) === folderHost &&
      isFolderRepo(repo) &&
      normalizeRuntimePathForComparison(repo.path) === normalizedPath
        ? `id:${composeWorktreeId(repo.id, repo.path)}`
        : null
    const view: BotLinkedProjectFolderView = {
      path,
      displayName: input.displayName?.trim() || repo?.displayName?.trim() || pathBasename(path),
      repoId: repo?.id ?? input.repoId ?? null,
      hostId: folderHost,
      kind: input.kind,
      workspaceSelector
    }
    const existing = found.get(key)
    if (!existing || (!existing.workspaceSelector && view.workspaceSelector)) {
      found.set(key, view)
    }
  }

  for (const member of project.members ?? []) {
    if (member.kind !== 'folder') {
      continue
    }
    const memberRepos = reposFor(member.repoId, member.sourceHostId)
    if (memberRepos.length > 0) {
      for (const repo of memberRepos) {
        add({
          path: repo.path,
          displayName: member.displayName,
          repo,
          repoId: member.repoId,
          hostId: getRepoExecutionHostId(repo),
          kind: member.kind
        })
      }
    } else if (member.sourcePath) {
      add({
        path: member.sourcePath,
        displayName: member.displayName,
        repoId: member.repoId,
        hostId: member.sourceHostId ?? LOCAL_EXECUTION_HOST_ID,
        kind: member.kind
      })
    }
  }
  for (const repoId of project.sourceRepoIds) {
    for (const repo of reposFor(repoId)) {
      if (!isFolderRepo(repo)) {
        continue
      }
      add({
        path: repo.path,
        displayName: repo.displayName,
        repo,
        repoId: repo.id,
        hostId: getRepoExecutionHostId(repo),
        kind: 'folder'
      })
    }
  }
  for (const setup of catalog.projectHostSetups ?? []) {
    if (setup.projectId !== project.id) {
      continue
    }
    const candidates = reposFor(setup.repoId, setup.hostId)
    const normalizedSetupPath = normalizeRuntimePathForComparison(setup.path)
    const repo =
      candidates.find(
        (entry) => normalizeRuntimePathForComparison(entry.path) === normalizedSetupPath
      ) ?? candidates[0]
    const folder = setup.kind === 'folder' || (repo !== undefined && isFolderRepo(repo))
    if (!folder) {
      continue
    }
    add({
      path: repo?.path ?? setup.path,
      displayName: setup.displayName,
      repo,
      repoId: setup.repoId || repo?.id,
      hostId: setup.hostId ?? (repo ? getRepoExecutionHostId(repo) : LOCAL_EXECUTION_HOST_ID),
      kind: 'folder'
    })
  }
  return [...found.values()].sort(
    (left, right) =>
      left.path.localeCompare(right.path, 'en-US') || left.hostId.localeCompare(right.hostId)
  )
}

/** The portable reference saved on the bot when a Folder Project is linked. */
export function botLinkedProjectFromProject(
  project: Project,
  catalog: BotLinkedProjectCatalog,
  hostId?: ExecutionHostId
): BotLinkedProject {
  const folders = resolveProjectFolders(project, catalog, hostId)
    .map(({ path, displayName }) => ({ path, displayName }))
    .slice(0, BOT_MAX_LINKED_PROJECT_FOLDERS)
  return {
    projectId: project.id,
    displayName: project.displayName,
    ...(folders.length > 0 ? { folders } : {})
  }
}

export function resolveBotLinkedProjects(
  bot: { linkedProjects?: readonly BotLinkedProject[] },
  catalog: BotLinkedProjectCatalog,
  hostId?: ExecutionHostId
): BotLinkedProjectView[] {
  const projectById = new Map(catalog.projects.map((project) => [project.id, project]))
  return (bot.linkedProjects ?? []).map((link) => {
    const project = projectById.get(link.projectId)
    if (!project) {
      return {
        projectId: link.projectId,
        displayName: link.displayName,
        status: 'unresolved' as const,
        folders: [],
        savedFolders: link.folders ?? []
      }
    }
    const folders = resolveProjectFolders(project, catalog, hostId)
    if (hostId && folders.length === 0) {
      return {
        projectId: project.id,
        displayName: project.displayName,
        status: 'unresolved' as const,
        folders: [],
        savedFolders: link.folders ?? []
      }
    }
    return {
      projectId: project.id,
      displayName: project.displayName,
      status: 'linked' as const,
      folders,
      savedFolders: link.folders ?? []
    }
  })
}

/** Projects matching a link selector: exact id first, otherwise a case-insensitive display name. */
export function matchProjectsBySelector(selector: string, projects: readonly Project[]): Project[] {
  const wanted = selector.trim()
  if (!wanted) {
    return []
  }
  const byId = projects.filter((project) => project.id === wanted)
  if (byId.length > 0) {
    return byId
  }
  const lower = wanted.toLowerCase()
  return projects.filter((project) => project.displayName.trim().toLowerCase() === lower)
}

/** Repo ids of every linked project on this host, for linked skills and project instructions. */
export function linkedProjectRepoIds(
  bot: { linkedProjects?: readonly BotLinkedProject[] },
  catalog: BotLinkedProjectCatalog
): string[] {
  const projectById = new Map(catalog.projects.map((project) => [project.id, project]))
  const seen = new Set<string>()
  const out: string[] = []
  for (const link of bot.linkedProjects ?? []) {
    const project = projectById.get(link.projectId)
    if (!project) {
      continue
    }
    for (const repoId of projectRepoIds(project, catalog)) {
      if (!seen.has(repoId)) {
        seen.add(repoId)
        out.push(repoId)
      }
    }
  }
  return out
}
