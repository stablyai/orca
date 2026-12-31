const GITHUB_PROJECT_PATH = /^\/(?:orgs|users)\/[^/]+\/projects\/\d+(?:\/|$)/i
const GITHUB_OPEN_ISSUE = /^([^|/]+)\|([^|/]+)\|(\d+)$/
const GITLAB_ITEM_PATH = /\/-\/(?:issues\/(?:incident\/)?|work_items\/|merge_requests\/)\d/i
const GITLAB_EPIC_LIST_PATH = /\/-\/epic(?:s|_boards)(?:\/|$)/i

/** A GitHub project board or GitLab list names the issue open beside it in its query; this is that issue's own page. */
export function openItemUrl(url: URL): URL {
  const path = GITHUB_PROJECT_PATH.test(url.pathname)
    ? githubOpenIssuePath(url.searchParams.get('issue'))
    : url.pathname.includes('/-/') && !GITLAB_ITEM_PATH.test(url.pathname)
      ? gitLabOpenItemPath(url)
      : null
  return path ? new URL(`${url.origin}${path}`) : url
}

/** `owner|repo|number` */
function githubOpenIssuePath(issue: string | null): string | null {
  const match = GITHUB_OPEN_ISSUE.exec(issue ?? '')
  return match && `/${match[1]}/${match[2]}/issues/${match[3]}`
}

/** `show` is base64 of `{"iid":"12","full_path":"group/project","id":5}`; the list is that project's or a group's above it. */
function gitLabOpenItemPath(url: URL): string | null {
  const owner = url.pathname.slice(1, url.pathname.indexOf('/-/'))
  const list = owner.replace(/^groups\//i, '')
  const isGroup = owner !== list
  try {
    const item: unknown = JSON.parse(atob(url.searchParams.get('show') ?? ''))
    if (!item || typeof item !== 'object' || !('iid' in item) || !('full_path' in item)) {
      return null
    }
    const project = String(item.full_path)
    // An epic belongs to a group, so it has no project page.
    if (
      GITLAB_EPIC_LIST_PATH.test(url.pathname) ||
      (isGroup && project.toLowerCase() === list.toLowerCase())
    ) {
      return null
    }
    return `${project}/`.toLowerCase().startsWith(`${list}/`.toLowerCase())
      ? `/${project}/-/issues/${String(item.iid)}`
      : null
  } catch {
    return null
  }
}
