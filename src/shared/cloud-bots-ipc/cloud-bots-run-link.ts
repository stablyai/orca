// Opaque Slack run links (DESIGN 4.2): `<connector>/cb/<token>` hands off to
// `orca://cloud-bots/link?t=<token>`, which the signed-in desktop resolves with
// `GET /v1/cloud-bots/links/:token`. The shapes live in the C1 wire.
import { CLOUD_BOTS_LINK_DEEP_LINK, RunLinkToken } from '../cloud-bots/cloud-bots-conversation-wire'

/** The token of an `orca://cloud-bots/link?t=<token>` argument, or null for anything else. */
export function cloudBotRunLinkToken(value: string): string | null {
  if (!value.startsWith(`${CLOUD_BOTS_LINK_DEEP_LINK}?`)) {
    return null
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  const token = url.searchParams.get('t')
  return token !== null && RunLinkToken.safeParse(token).success ? token : null
}

export function formatCloudBotRunLink(token: string): string {
  return `${CLOUD_BOTS_LINK_DEEP_LINK}?t=${token}`
}
