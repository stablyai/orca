import { withTimeout } from '../concurrency/promise-timeout-fallback'
import {
  GITHUB_PREVIEW_REFUSED,
  type GitHubPreviewRefused
} from '../github/work-items/work-item-preview-refusal'
import {
  matchesGitHubWorkItemTarget,
  type GitHubWorkItemTarget
} from '../github/work-items/work-item-target'
import type { GitHubWorkItem } from '../github/work-items/work-item-types'
import { getGitRemoteProviderIdentity } from '../project/host-setup/project-host-setup-projection'
import type { Repo } from '../repository/repo-types'
import { buildTaskSourceContextFromRepo } from '../work-items/task-source-context'
import type { WorkspaceAttachment } from '../worktree/types'

export type GitHubReferencePreview = Omit<GitHubWorkItem, 'repoId'> | GitHubPreviewRefused | null

export async function resolveGitHubReferences(
  repo: Repo,
  items: WorkspaceAttachment[],
  preview: (target: GitHubWorkItemTarget, timeoutMs: number) => Promise<GitHubReferencePreview>
): Promise<WorkspaceAttachment[]> {
  const repository = getGitRemoteProviderIdentity(repo)
  if (!repository) {
    return items
  }
  const taskSourceContext = buildTaskSourceContextFromRepo({
    provider: 'github',
    projectId: repo.id,
    repo,
    providerIdentity: repository
  })
  if (!taskSourceContext) {
    return items
  }
  // One budget for the entire batch. Offline or unavailable previews leave URL-only links intact.
  const deadline = Date.now() + 10_000
  const resolved = [...items]
  for (const [index, item] of items.entries()) {
    const timeoutMs = deadline - Date.now()
    if (timeoutMs <= 0) {
      break
    }
    const { type, number, url } = item
    if (
      item.provider !== 'github' ||
      !url ||
      type === 'mr' ||
      item.title ||
      item.taskSourceContext
    ) {
      continue
    }
    const target = { repository, type, number }
    if (!matchesGitHubWorkItemTarget({ type, number, url }, target)) {
      continue
    }
    const result = await withTimeout(preview(target, timeoutMs), timeoutMs, null)
    if (
      result &&
      result !== GITHUB_PREVIEW_REFUSED &&
      typeof result.title === 'string' &&
      result.title.trim() &&
      matchesGitHubWorkItemTarget(result, target)
    ) {
      resolved[index] = { ...item, taskSourceContext, title: result.title.trim() }
    }
  }
  return resolved
}
