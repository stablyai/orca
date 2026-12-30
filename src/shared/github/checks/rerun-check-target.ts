import type { GitHubRepositoryIdentity } from '../repositories/repository-identity'
import type { GitHubRerunPRCheckInput } from './check-types'

type RerunTarget =
  | { kind: 'job' | 'check'; id: number }
  | { kind: 'verify'; id: number; runId: number; allowRerequest: boolean }

function validId(id: number): boolean {
  return Number.isSafeInteger(id) && id > 0
}

function actionsLink(url: string, repo: GitHubRepositoryIdentity) {
  try {
    const parsed = new URL(url)
    const match = /^\/([^/]+)\/([^/]+)\/actions\/runs\/([1-9]\d*)(?:\/job\/([1-9]\d*))?\/?$/.exec(
      parsed.pathname
    )
    if (!match) {
      return parsed.pathname.includes('/actions/runs/') ? null : {}
    }
    const [, owner, name, run, job] = match
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      parsed.host !== new URL(`https://${repo.host ?? 'github.com'}`).host ||
      owner.toLowerCase() !== repo.owner.toLowerCase() ||
      name.toLowerCase() !== repo.repo.toLowerCase() ||
      !validId(Number(run)) ||
      (job !== undefined && !validId(Number(job)))
    ) {
      return null
    }
    return { runId: Number(run), jobId: job === undefined ? undefined : Number(job) }
  } catch {
    return null
  }
}

export function resolveRerunCheckTarget(
  { checkRunId, workflowRunId, url }: GitHubRerunPRCheckInput,
  ownerRepo: GitHubRepositoryIdentity | null | undefined
): RerunTarget | null {
  if (
    !ownerRepo ||
    (checkRunId !== undefined && !validId(checkRunId)) ||
    (workflowRunId !== undefined && !validId(workflowRunId)) ||
    (url != null && (typeof url !== 'string' || url.length > 4096))
  ) {
    return null
  }
  const link = url == null ? {} : actionsLink(url, ownerRepo)
  if (
    !link ||
    (link.runId !== undefined && workflowRunId !== undefined && link.runId !== workflowRunId)
  ) {
    return null
  }
  if (link.jobId !== undefined && checkRunId !== undefined) {
    return link.jobId === checkRunId ? { kind: 'job', id: checkRunId } : null
  }
  const id = checkRunId ?? link.jobId
  if (id === undefined) {
    return null
  }
  const runId = workflowRunId ?? link.runId
  return runId === undefined
    ? { kind: 'check', id }
    : { kind: 'verify', id, runId, allowRerequest: checkRunId !== undefined }
}
