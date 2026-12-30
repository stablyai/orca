// Lightweight pure-scalar connector return-link contract (zero runtime dependencies) so WebView
// boot code can validate and parse `orca://<source>/link?t=<token>` without pulling cloud schemas.

/** The services offered for a sign-in of their own (part of the cloud contract's list of this name). */
export const CONNECTOR_CONNECT_SOURCES = ['linear', 'github', 'slack', 'discord'] as const
export type ConnectorSignInSource = (typeof CONNECTOR_CONNECT_SOURCES)[number]
/** Every service a browser trip can come back from: Teams only from a bot's setup (`bots.teams.setUp`). */
export const CONNECTOR_TRIP_SOURCES = [...CONNECTOR_CONNECT_SOURCES, 'teams'] as const
export type ConnectorConnectSource = (typeof CONNECTOR_TRIP_SOURCES)[number]
export type ConnectorLinkSource = ConnectorConnectSource

/**
 * `orca://<source>/link?t=<result>` from a connect trip's "Open Orca", when this computer had no
 * loopback port: the trip's one-time result, redeemed as is.
 */
export type ConnectorLinkDeepLink = { source: ConnectorLinkSource; token: string }

// Bounded as the host's redeem takes it; the code's own shape is the cloud contract's, checked where it's redeemed.
export const CONNECTOR_LINK_TOKEN_PATTERN = /^[A-Za-z0-9_-]{1,512}$/

// 32 random bytes, base64url: the cloud's one-time connect result code (connect-messages.ts).
export const CONNECTOR_CONNECT_CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/

// Loopback path Orca Cloud redirects to when a trip supplies loopbackPort + loopbackNonce (connect-messages.ts).
export const CONNECTOR_CONNECT_LOOPBACK_PATH = '/connector/done'

/** A connect trip's `orca://<source>/link?t=<result>`, its result unchecked against the cloud contract. */
export function parseConnectorLinkUrl(value: string): ConnectorLinkDeepLink | null {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return null
  }
  const source = CONNECTOR_TRIP_SOURCES.find((known) => known === url.host)
  const token = url.searchParams.get('t')
  return url.protocol === 'orca:' &&
    source !== undefined &&
    /^\/link\/?$/.test(url.pathname) &&
    token !== null &&
    CONNECTOR_LINK_TOKEN_PATTERN.test(token)
    ? { source, token }
    : null
}
