// MCP Apps (SEP-1865): a tool whose `_meta.ui.resourceUri` names a `ui://` HTML resource the host renders.

export const MCP_APP_PROTOCOL_VERSION = '2026-01-26'
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app'
export const MCP_APP_RESOURCE_SCHEME = 'ui://'
/** Frame names carry this prefix so the main process contains their navigation from creation. */
export const MCP_APP_FRAME_NAME_PREFIX = 'orca-mcp-app:'
export const MCP_APP_MAX_HTML_BYTES = 4 * 1024 * 1024
// Leave room for an escaped HTML page and the RPC envelope under the 4 MiB wire cap.
export const MCP_APP_MAX_SNAPSHOT_BYTES = 3 * 1024 * 1024

const MAX_RESOURCE_URI_LENGTH = 4096
const MAX_DOMAINS = 32
const MAX_DOMAIN_LENGTH = 256
// Scheme-qualified origins with at most a leading subdomain wildcard, so a server can't widen the policy.
const DOMAIN_PATTERN = /^(?:https?|wss?):\/\/(\*\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::\d{1,5})?$/i
// The app runs on the person's machine, where loopback reaches services its server can't.
const LOOPBACK_HOST = /^(?:localhost|.*\.localhost|127(?:\.\d+){3}|0\.0\.0\.0)$/i

export type McpAppCsp = {
  connectDomains?: string[]
  resourceDomains?: string[]
  baseUriDomains?: string[]
}

// No `frameDomains`: the host's frame guard contains an app's navigation, nested frames included.
const CSP_KEYS = ['connectDomains', 'resourceDomains', 'baseUriDomains'] as const
const PERMISSION_KEYS = ['camera', 'microphone', 'geolocation', 'clipboardWrite'] as const

export type McpAppPermission = (typeof PERMISSION_KEYS)[number]

/** The MCP CallToolResult an app reads; content blocks stay as the server sent them. */
export type McpAppToolResult = {
  content: unknown[]
  structuredContent?: Record<string, unknown>
  isError?: boolean
  _meta?: Record<string, unknown>
}

/** Everything an app needs after its agent is gone; stored once on the chat's host. */
export type McpAppSnapshot = {
  /** The reader verified a legacy document but the host cannot bind actions to its row. */
  requiresHostUpgrade?: boolean
  toolsDisabled?: boolean
  html: string
  csp?: McpAppCsp
  permissions?: McpAppPermission[]
  /** The tool's definition as the agent listed it, for the app's host context. */
  tool?: Record<string, unknown>
  input: unknown
  result: McpAppToolResult | null
  cancelled?: string
  preview?: boolean
  unavailable?: boolean
  /** Host verified this recovered document against an earlier successful result. */
  verifiedResources?: boolean
}

/** On the journal's tool row: the raw names the agent routes by, and where the snapshot lives. */
export type AgentJournalMcpApp = {
  server: string
  tool: string
  resourceUri: string
  /** The call's input, result and the app's policy; the document lives apart, once per content. */
  viewId?: string
  revision?: string
  cancelled?: boolean
  previewState?: 'running' | 'unavailable'
  snapshotPath: string
  documentPath: string
  prefersBorder?: boolean
}

// Older hosts look only at mcpApp and cannot enforce view identity or completion.
export function journalMcpApp<T extends { viewId?: string }>(body: {
  mcpAppView?: T
  mcpApp?: T
}): T | undefined {
  if (body.mcpAppView !== undefined) {
    return body.mcpAppView.viewId ? body.mcpAppView : undefined
  }
  return body.mcpApp
}

/** On a tool-call block: the row to ask the chat's host about; its storage stays on the host. */
export type NativeChatMcpAppRef = Omit<AgentJournalMcpApp, 'snapshotPath' | 'documentPath'> & {
  itemId: string
  legacyRow?: string
}

export function mcpAppLegacyRow(item: { sequence: number; revision: number }): string {
  return JSON.stringify([item.sequence, item.revision])
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A `ui://` URI within bounds, else null. */
export function readMcpAppResourceUri(value: unknown): string | null {
  return typeof value === 'string' &&
    value.length <= MAX_RESOURCE_URI_LENGTH &&
    value.startsWith(MCP_APP_RESOURCE_SCHEME)
    ? value
    : null
}

/** A tool's `_meta.ui.resourceUri`, or the deprecated flat `ui/resourceUri`. */
export function mcpAppToolResourceUri(meta: unknown): string | null {
  if (!isRecord(meta)) {
    return null
  }
  return (
    readMcpAppResourceUri(isRecord(meta.ui) ? meta.ui.resourceUri : undefined) ??
    readMcpAppResourceUri(meta['ui/resourceUri'])
  )
}

/** Tools default to both audiences; one that lists visibility without `app` is the model's only. */
export function mcpAppToolCallableByApp(meta: unknown): boolean {
  const visibility = isRecord(meta) && isRecord(meta.ui) ? meta.ui.visibility : undefined
  return !Array.isArray(visibility) || visibility.includes('app')
}

function isAllowedDomain(domain: unknown): domain is string {
  const match =
    typeof domain === 'string' && domain.length <= MAX_DOMAIN_LENGTH
      ? DOMAIN_PATTERN.exec(domain)
      : null
  const [, wildcard, host] = match ?? []
  // A wildcard needs a registrable name under it, not a bare suffix such as `*.com`.
  return host !== undefined && !isLoopback(host) && (!wildcard || host.split('.').length >= 2)
}

// As the browser reads the host, so `2130706433` or `0x7f.1` is 127.0.0.1 too.
function isLoopback(host: string): boolean {
  try {
    return LOOPBACK_HOST.test(new URL(`http://${host}`).hostname)
  } catch {
    return true
  }
}

function readDomains(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const domains = value.filter(isAllowedDomain).slice(0, MAX_DOMAINS)
  return domains.length > 0 ? domains : undefined
}

export function readMcpAppCsp(value: unknown): McpAppCsp | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const csp: McpAppCsp = {}
  for (const key of CSP_KEYS) {
    const domains = readDomains(value[key])
    if (domains) {
      csp[key] = domains
    }
  }
  return Object.keys(csp).length > 0 ? csp : undefined
}

export function readMcpAppPermissions(value: unknown): McpAppPermission[] | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const granted = PERMISSION_KEYS.filter((key) => isRecord(value[key]))
  return granted.length > 0 ? granted : undefined
}

/** Content blocks MCP defines; anything else would make the app SDK reject the whole result. */
function isMcpContentBlock(block: unknown): boolean {
  if (!isRecord(block) || typeof block.type !== 'string') {
    return false
  }
  switch (block.type) {
    case 'text':
      return typeof block.text === 'string'
    case 'image':
    case 'audio':
      return typeof block.data === 'string' && typeof block.mimeType === 'string'
    case 'resource_link':
      return typeof block.uri === 'string' && typeof block.name === 'string'
    case 'resource':
      return (
        isRecord(block.resource) &&
        typeof block.resource.uri === 'string' &&
        (typeof block.resource.text === 'string' || typeof block.resource.blob === 'string')
      )
    default:
      return false
  }
}

/** Accepts a CallToolResult, or what Claude reports for one: its content alone, an array of
 *  blocks or one string, unless the result carried more than content. */
export function readMcpAppToolResult(value: unknown): McpAppToolResult | null {
  if (typeof value === 'string' || Array.isArray(value)) {
    return readMcpAppToolResult({ content: value })
  }
  if (
    !isRecord(value) ||
    (typeof value.content !== 'string' &&
      !Array.isArray(value.content) &&
      (value.content !== undefined || !isRecord(value.structuredContent))) ||
    (value.isError !== undefined && typeof value.isError !== 'boolean') ||
    (value.structuredContent !== undefined && !isRecord(value.structuredContent))
  ) {
    return null
  }
  const content =
    typeof value.content === 'string'
      ? [{ type: 'text', text: value.content }]
      : Array.isArray(value.content)
        ? value.content.filter(isMcpContentBlock)
        : []
  if (
    Array.isArray(value.content) &&
    value.content.length &&
    !content.length &&
    !isRecord(value.structuredContent)
  ) {
    return null
  }
  return {
    content,
    ...(isRecord(value.structuredContent) ? { structuredContent: value.structuredContent } : {}),
    ...(value.isError === true ? { isError: true } : {}),
    ...(isRecord(value._meta) ? { _meta: value._meta } : {})
  }
}
