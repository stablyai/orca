// How a person names a cloud-bot run to the CLI (and later the phone): the run id the desktop shows
// (cbr_…), or a run link, the Orca deep link `orca://cloud-bots/link?t=<token>` or the Slack link
// `https://<connector>/cb/<token>` (DESIGN 4.2). A link's token names nothing by itself: it resolves
// through GET /v1/cloud-bots/links/:token, which checks `inspect` like every other read, so a link
// the caller can't see is "not found" exactly as an unknown run id is.
import { CLOUD_BOTS_LINK_DEEP_LINK, RunLinkToken } from '../cloud-bots/cloud-bots-conversation-wire'
import { RunId } from '../cloud-bots/cloud-bots-wire-primitives'

export type RunReference = { kind: 'run'; runId: string } | { kind: 'link'; token: string }

const tokenOf = (value: string | null | undefined): string | null =>
  value !== null && value !== undefined && RunLinkToken.safeParse(value).success ? value : null

export function parseRunReference(raw: string): RunReference | null {
  const value = raw.trim()
  if (RunId.safeParse(value).success) {
    return { kind: 'run', runId: value }
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (`${url.protocol}//${url.host}${url.pathname}` === CLOUD_BOTS_LINK_DEEP_LINK) {
    const token = tokenOf(url.searchParams.get('t'))
    return token ? { kind: 'link', token } : null
  }
  // The Slack link: https only, no credentials, exactly /cb/<token>.
  const slack = /^\/cb\/([^/]+)$/.exec(url.pathname)
  if (url.protocol === 'https:' && !url.username && !url.password && slack) {
    const token = tokenOf(slack[1])
    return token ? { kind: 'link', token } : null
  }
  return null
}
