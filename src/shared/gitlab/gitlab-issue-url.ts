import type { GitLabProjectRef } from './gitlab-types'

function decodePathSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

/** Issue web URL on the project's own host; self-hosted is the normal case, so never default it. */
export function buildGitLabIssueUrl(project: GitLabProjectRef, number: number): string | null {
  if (!project.host || !project.path) {
    return null
  }
  // Parsed slugs keep URL.pathname's encoding; decode first so `%73` is not re-encoded to `%2573`.
  const path = project.path
    .split('/')
    .map((segment) => encodeURIComponent(decodePathSegment(segment)))
    .join('/')
  return `https://${project.host}/${path}/-/issues/${number}`
}
