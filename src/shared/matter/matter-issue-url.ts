/** Local patch (item 188): Matter links use the server origin plus `?issue=`/`?project=` deep links. */

const HTTP_URL = /^https?:\/\//i

export function normalizeMatterBaseUrl(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  if (!trimmed || !HTTP_URL.test(trimmed)) {
    return null
  }
  try {
    const url = new URL(trimmed)
    if (url.username || url.password) {
      return null
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return null
    }
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
  } catch {
    return null
  }
}

export function buildMatterIssueUrl(baseUrl: string | null | undefined, issueId: string): string {
  const origin = normalizeMatterBaseUrl(baseUrl) ?? ''
  const id = issueId.trim()
  return id ? `${origin}/?issue=${encodeURIComponent(id)}` : origin || id
}
