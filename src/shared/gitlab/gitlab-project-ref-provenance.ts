import type { GitLabProjectRef } from './gitlab-types'

function hostMatches(url: URL, refHost: string): boolean {
  const target = refHost.trim().toLowerCase()
  if (!target) {
    return false
  }
  return target.includes(':')
    ? url.host.toLowerCase() === target
    : url.hostname.toLowerCase() === target
}

/** Derives explicit web-root (`subfolder: ''`) or mounted subfolder provenance from a GitLab item URL. */
export function deriveExpectedGitLabProjectRef(item: {
  projectRef?: GitLabProjectRef
  url?: string
}): GitLabProjectRef | undefined {
  const { projectRef, url } = item
  if (!projectRef || projectRef.subfolder !== undefined || !url) {
    return projectRef
  }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return projectRef
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    !hostMatches(parsed, projectRef.host)
  ) {
    return projectRef
  }
  const sepIdx = parsed.pathname.indexOf('/-/')
  if (sepIdx <= 0) {
    return projectRef
  }
  let webProjectPath: string
  try {
    webProjectPath = decodeURIComponent(parsed.pathname.slice(0, sepIdx))
      .trim()
      .replace(/^\/+|\/+$/g, '')
  } catch {
    return projectRef
  }
  const refPath = projectRef.path.trim().replace(/^\/+|\/+$/g, '')
  if (!refPath) {
    return projectRef
  }
  const webLower = webProjectPath.toLowerCase()
  const refLower = refPath.toLowerCase()
  if (webLower === refLower) {
    return { ...projectRef, subfolder: '' }
  }
  if (webLower.endsWith(`/${refLower}`)) {
    return {
      ...projectRef,
      subfolder: webProjectPath.slice(0, webProjectPath.length - refPath.length - 1)
    }
  }
  return projectRef
}
