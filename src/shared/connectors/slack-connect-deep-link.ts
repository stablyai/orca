// `orca://slack/connect`: a cloud bot's Slack reply to someone it can't place ("Link your Slack
// account"), through the connector's /bots/link-slack page. It carries nothing: Orca opens
// Linked accounts and starts Sign in with Slack, which proves the Slack person while this signed-in
// computer proves the Orca account, so a forwarded link can't link anyone to someone else.
export const SLACK_CONNECT_DEEP_LINK = 'orca://slack/connect'

export function isSlackConnectDeepLink(value: string): boolean {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return false
  }
  return url.protocol === 'orca:' && url.host === 'slack' && /^\/connect\/?$/.test(url.pathname)
}
