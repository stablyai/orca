const GITHUB_PROJECT_PATH = /^\/(?:orgs|users)\/[^/]+\/projects\/\d+(?:\/|$)/i
const GITHUB_OPEN_ISSUE = /^([^|/]+)\|([^|/]+)\|(\d+)$/
const GITLAB_ITEM_PATH = /\/-\/(?:issues\/(?:incident\/)?|work_items\/|merge_requests\/)\d/i

/** A GitHub project board or GitLab list names the issue open beside it in its query; this is that issue's own page. */
export function openItemUrl(url: URL): URL {
  const path = GITHUB_PROJECT_PATH.test(url.pathname)
    ? githubOpenIssuePath(url.searchParams.get('issue'))
    : url.pathname.includes('/-/') && !GITLAB_ITEM_PATH.test(url.pathname)
      ? gitLabOpenItemPath(url.searchParams.get('show'))
      : null
  return path ? new URL(`${url.origin}${path}`) : url
}

/** `owner|repo|number` */
function githubOpenIssuePath(issue: string | null): string | null {
  const match = GITHUB_OPEN_ISSUE.exec(issue ?? '')
  return match && `/${match[1]}/${match[2]}/issues/${match[3]}`
}

/** Base64 of `{"iid":"12","full_path":"group/project","id":5}` */
function gitLabOpenItemPath(show: string | null): string | null {
  try {
    const item: unknown = show && JSON.parse(atob(show))
    return item && typeof item === 'object' && 'iid' in item && 'full_path' in item
      ? `/${String(item.full_path)}/-/issues/${String(item.iid)}`
      : null
  } catch {
    return null
  }
}
