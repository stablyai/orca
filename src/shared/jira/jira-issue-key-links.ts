type MarkdownNode = {
  type: string
  value?: string
  url?: string
  title?: string | null
  data?: unknown
  children?: MarkdownNode[]
}

/** Project key (upper-cased) to the site URL its issues browse under. */
export type JiraKeySites = ReadonlyMap<string, string>

// Not part of a longer word, path or file name, so `src/ABC-1.ts` and `foo-ABC-1` stay plain.
const JIRA_KEY_PATTERN = /(?<![\w./\\-])([A-Z][A-Z0-9_]+)-[1-9]\d*(?!\.?[\w/\\-])/g

export function jiraBrowseUrl(siteUrl: string, issueKey: string): string {
  return `${siteUrl.replace(/\/+$/, '')}/browse/${issueKey}`
}

function splitJiraKeyText(value: string, sites: JiraKeySites): MarkdownNode[] {
  const parts: MarkdownNode[] = []
  let cursor = 0
  for (const match of value.matchAll(JIRA_KEY_PATTERN)) {
    const siteUrl = sites.get(match[1])
    if (!siteUrl) {
      continue
    }
    const index = match.index ?? 0
    if (index > cursor) {
      parts.push({ type: 'text', value: value.slice(cursor, index) })
    }
    parts.push({
      type: 'link',
      url: jiraBrowseUrl(siteUrl, match[0]),
      title: null,
      children: [{ type: 'text', value: match[0] }]
    })
    cursor = index + match[0].length
  }
  if (cursor === 0) {
    return [{ type: 'text', value }]
  }
  if (cursor < value.length) {
    parts.push({ type: 'text', value: value.slice(cursor) })
  }
  return parts
}

/** Turns `ABC-123` in an mdast tree's text into a link to its Jira issue, in place, when `ABC` is a known project. */
export function linkJiraIssueKeys(node: MarkdownNode, sites: JiraKeySites): void {
  if (
    !node.children ||
    node.type === 'link' ||
    node.type === 'linkReference' ||
    node.type === 'image'
  ) {
    return
  }
  const nextChildren: MarkdownNode[] = []
  for (const child of node.children) {
    // Text an earlier pass drew as something else, such as a mention chip, stays as drawn.
    if (child.type === 'text' && child.value !== undefined && child.data === undefined) {
      for (const part of splitJiraKeyText(child.value, sites)) {
        nextChildren.push(part)
      }
    } else {
      linkJiraIssueKeys(child, sites)
      nextChildren.push(child)
    }
  }
  node.children = nextChildren
}
