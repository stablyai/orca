import type { GitLabProjectRef } from './gitlab-types'

/** Issue web URL on the project's own host; self-hosted is the normal case, so never default it. */
export function buildGitLabIssueUrl(project: GitLabProjectRef, number: number): string | null {
  if (!project.host || !project.path) {
    return null
  }
  const path = project.path.split('/').map(encodeURIComponent).join('/')
  return `https://${project.host}/${path}/-/issues/${number}`
}
