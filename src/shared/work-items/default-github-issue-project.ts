import {
  LOCAL_EXECUTION_HOST_ID,
  canonicalExecutionHostId,
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'
import { resolveGitHubWorkItemIdentity } from '../new-workspace/github-work-item-identity'
import { getNewWorkspaceDialogEligibleRepos } from '../new-workspace/new-workspace-dialog-repo'
import { isRepoHiddenFromProjects } from '../project/catalog/hidden-projects'
import type { ProjectHostSetup } from '../project/project-types'
import type { Repo } from '../repository/repo-types'

export const DEFAULT_GITHUB_ISSUE_REPO_ID_MAX_LENGTH = 512

export type DefaultGitHubIssueProjectSettings = {
  /** Default project (repo ID) preselected when starting a workspace from a GitHub issue; null uses the issue's own repository. */
  defaultGitHubIssueRepoId?: string | null
}

type DefaultGitHubIssueRepoCandidate = Pick<
  Repo,
  'id' | 'path' | 'connectionId' | 'executionHostId' | 'hiddenAt'
>

type DefaultGitHubIssueSetup = Pick<ProjectHostSetup, 'repoId' | 'hostId' | 'setupState'>

export function normalizeDefaultGitHubIssueRepoId(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  if (
    !trimmed ||
    trimmed.length > DEFAULT_GITHUB_ISSUE_REPO_ID_MAX_LENGTH ||
    trimmed.includes('\0')
  ) {
    return null
  }
  return trimmed
}

function sameExecutionHost(
  a: ExecutionHostId | null | undefined,
  b: ExecutionHostId | null | undefined
): boolean {
  if (!a || !b) {
    return false
  }
  return a === b || canonicalExecutionHostId(a) === canonicalExecutionHostId(b)
}

function isRepoSetupReady(
  repo: DefaultGitHubIssueRepoCandidate,
  projectHostSetups: readonly DefaultGitHubIssueSetup[] | undefined
): boolean {
  if (!projectHostSetups || projectHostSetups.length === 0) {
    return true
  }
  const hostId = getRepoExecutionHostId(repo)
  const matchingSetups = projectHostSetups.filter(
    (setup) => setup.repoId === repo.id && sameExecutionHost(setup.hostId, hostId)
  )
  return matchingSetups.length === 0 || matchingSetups.some((setup) => setup.setupState === 'ready')
}

function resolveDefaultGitHubIssueRepo<T extends DefaultGitHubIssueRepoCandidate>(args: {
  defaultGitHubIssueRepoId: unknown
  repos: readonly T[]
  projectHostSetups?: readonly DefaultGitHubIssueSetup[]
  actionableHostIds?: ReadonlySet<ExecutionHostId>
  preferredHostId?: ExecutionHostId | null
  issueHostId?: ExecutionHostId | null
}): T | null {
  const savedRepoId = normalizeDefaultGitHubIssueRepoId(args.defaultGitHubIssueRepoId)
  if (!savedRepoId) {
    return null
  }
  const candidates = getNewWorkspaceDialogEligibleRepos(args.repos).filter((repo) => {
    if (repo.id !== savedRepoId || isRepoHiddenFromProjects(repo)) {
      return false
    }
    const hostId = getRepoExecutionHostId(repo)
    if (args.actionableHostIds && !args.actionableHostIds.has(hostId)) {
      return false
    }
    return isRepoSetupReady(repo, args.projectHostSetups)
  })
  if (candidates.length === 0) {
    return null
  }
  if (candidates.length === 1) {
    return candidates[0]
  }
  const hostPriority: readonly (ExecutionHostId | null | undefined)[] = [
    args.preferredHostId,
    args.issueHostId,
    LOCAL_EXECUTION_HOST_ID
  ]
  for (const hostId of hostPriority) {
    if (!hostId) {
      continue
    }
    const matched = candidates.find((repo) =>
      sameExecutionHost(getRepoExecutionHostId(repo), hostId)
    )
    if (matched) {
      return matched
    }
  }
  return candidates[0]
}

export function resolveGitHubWorkItemStartRepo<T extends DefaultGitHubIssueRepoCandidate>(args: {
  item: {
    type: 'issue' | 'pr'
    number: number
    repoId: string
    repoHostId?: ExecutionHostId
    url?: string | null
  }
  defaultGitHubIssueRepoId: unknown
  repos: readonly T[]
  projectHostSetups?: readonly DefaultGitHubIssueSetup[]
  actionableHostIds?: ReadonlySet<ExecutionHostId>
  preferredHostId?: ExecutionHostId | null
}): { initialRepoId: string; defaultRepo: T | null } {
  // Pull requests need their own repository for branch checkout; never redirect them.
  if (resolveGitHubWorkItemIdentity(args.item).type !== 'issue') {
    return { initialRepoId: args.item.repoId, defaultRepo: null }
  }
  const issueRepo = args.repos.find(
    (repo) =>
      repo.id === args.item.repoId &&
      (!args.item.repoHostId ||
        sameExecutionHost(getRepoExecutionHostId(repo), args.item.repoHostId))
  )
  const issueHostId = args.item.repoHostId ?? (issueRepo ? getRepoExecutionHostId(issueRepo) : null)
  const defaultRepo = resolveDefaultGitHubIssueRepo({
    defaultGitHubIssueRepoId: args.defaultGitHubIssueRepoId,
    repos: args.repos,
    projectHostSetups: args.projectHostSetups,
    actionableHostIds: args.actionableHostIds,
    preferredHostId: args.preferredHostId,
    issueHostId
  })
  return defaultRepo
    ? { initialRepoId: defaultRepo.id, defaultRepo }
    : { initialRepoId: args.item.repoId, defaultRepo: null }
}
