// Lightweight pure-scalar connector return-link contract (zero runtime dependencies) so WebView
// boot code can validate and parse `topo://<source>/link?t=<token>` without pulling cloud schemas.

/** The services a person connects in one browser trip (checked against the cloud contract by connector-mirrored-constants.test.ts). */
export const CONNECTOR_CONNECT_SOURCES = ['linear', 'github', 'slack', 'discord'] as const
export type ConnectorConnectSource = (typeof CONNECTOR_CONNECT_SOURCES)[number]
export type ConnectorLinkSource = ConnectorConnectSource

// Why orca: links minted by Orca-branded hosts and cloud still name the upstream scheme.
export const APP_LINK_PROTOCOLS: ReadonlySet<string> = new Set(['topo:', 'orca:'])

/**
 * `topo://<source>/link?t=<result>` from a connect trip's "Open Topo", when this computer had no
 * loopback port: the trip's one-time result, redeemed as is.
 */
export type ConnectorLinkDeepLink = { source: ConnectorLinkSource; token: string }

// Bounded as the host's redeem takes it; the code's own shape is the cloud contract's, checked where it's redeemed.
export const CONNECTOR_LINK_TOKEN_PATTERN = /^[A-Za-z0-9_-]{1,512}$/

// 32 random bytes, base64url: the cloud's one-time connect result code (connect-messages.ts).
export const CONNECTOR_CONNECT_CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/

// Loopback path Topo Cloud redirects to when a trip supplies loopbackPort + loopbackNonce (connect-messages.ts).
export const CONNECTOR_CONNECT_LOOPBACK_PATH = '/connector/done'

/** A connect trip's `topo://<source>/link?t=<result>`, its result unchecked against the cloud contract. */
export function parseConnectorLinkUrl(value: string): ConnectorLinkDeepLink | null {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return null
  }
  const source = CONNECTOR_CONNECT_SOURCES.find((known) => known === url.host)
  const token = url.searchParams.get('t')
  return APP_LINK_PROTOCOLS.has(url.protocol) &&
    source !== undefined &&
    /^\/link\/?$/.test(url.pathname) &&
    token !== null &&
    CONNECTOR_LINK_TOKEN_PATTERN.test(token)
    ? { source, token }
    : null
}
