// The web-client link slackThreadUrl writes: a channel or DM, optionally one thread in it.
const SLACK_CLIENT_LINK =
  /^https:\/\/app\.slack\.com\/client\/([A-Z0-9]+)\/([CGD][A-Z0-9]+)(?:\/thread\/\2-(\d+(?:\.\d+)?))?\/?$/

/** The slack:// deep link that opens a Slack web-client link in the Slack app; null for any other link. */
export function slackAppLinkOf(webUrl: string): string | null {
  const match = SLACK_CLIENT_LINK.exec(webUrl)
  if (!match) {
    return null
  }
  const [, team, channel, threadTs] = match
  const params = new URLSearchParams({ team, id: channel })
  if (threadTs) {
    params.set('message', threadTs)
    params.set('thread_ts', threadTs)
  }
  return `slack://channel?${params.toString()}`
}
