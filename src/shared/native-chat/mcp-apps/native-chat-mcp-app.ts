import { yieldToEventLoop } from '../../concurrency/event-loop-yield'
import { fingerprintStringList } from '../../text/string-fingerprint'
import { isPlainRecord } from '../../validation/plain-record'

// MCP Apps (SEP-1865): a tool whose `_meta.ui.resourceUri` names a `ui://` HTML resource the host renders.

export const MCP_APP_PROTOCOL_VERSION = '2026-01-26'
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app'
export const MCP_APP_RESOURCE_SCHEME = 'ui://'
/** Frame names carry this prefix so the main process contains their navigation from creation. */
export const MCP_APP_FRAME_NAME_PREFIX = 'orca-mcp-app:'
/** A snapshot travels in one remote reply, whose JSON is capped at 4 MiB. */
export const MCP_APP_MAX_SNAPSHOT_BYTES = 3 * 1024 * 1024

export const MAX_RESOURCE_URI_LENGTH = 4096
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
  html: string
  csp?: McpAppCsp
  permissions?: McpAppPermission[]
  /** The tool's definition as the agent listed it, for the app's host context. */
  tool?: Record<string, unknown>
  input: unknown
  result: McpAppToolResult | null
}

/** On the journal's tool row: the raw names the agent routes by, and where the snapshot lives. */
export type AgentJournalMcpApp = {
  server: string
  tool: string
  resourceUri: string
  /** The call's input, result and the app's policy; the document lives apart, once per content. */
  snapshotPath: string
  documentPath: string
  hasAppData?: boolean
  prefersBorder?: boolean
}

/** On a tool-call block: the row to ask the chat's host about; its storage stays on the host. */
export type NativeChatMcpAppRef = Omit<
  AgentJournalMcpApp,
  'snapshotPath' | 'documentPath' | 'hasAppData'
> & {
  itemId: string
  version?: string
}

/** The host stores both files by content. Keep its local paths off the wire. */
export function mcpAppVersion(app: AgentJournalMcpApp): string {
  return fingerprintStringList([
    app.server,
    app.tool,
    app.resourceUri,
    app.documentPath,
    app.snapshotPath
  ])
}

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
  if (!isPlainRecord(meta)) {
    return null
  }
  return (
    readMcpAppResourceUri(isPlainRecord(meta.ui) ? meta.ui.resourceUri : undefined) ??
    readMcpAppResourceUri(meta['ui/resourceUri'])
  )
}

/** Tools default to both audiences; one that lists visibility without `app` is the model's only. */
export function mcpAppToolCallableByApp(meta: unknown): boolean {
  const visibility = isPlainRecord(meta) && isPlainRecord(meta.ui) ? meta.ui.visibility : undefined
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

export async function readMcpAppCsp(value: unknown): Promise<McpAppCsp | undefined> {
  if (!isPlainRecord(value)) {
    return undefined
  }
  const csp: McpAppCsp = {}
  for (const key of CSP_KEYS) {
    const entries = value[key]
    if (!Array.isArray(entries)) {
      continue
    }
    const domains: string[] = []
    for (let i = 0; i < entries.length && domains.length < MAX_DOMAINS; i++) {
      // A long run of invalid origins must not block the chat host.
      if (i > 0 && i % 2048 === 0) {
        await yieldToEventLoop()
      }
      const domain: unknown = entries[i]
      if (isAllowedDomain(domain)) {
        domains.push(domain)
      }
    }
    if (domains.length) {
      csp[key] = domains
    }
  }
  return Object.keys(csp).length > 0 ? csp : undefined
}

export function readMcpAppPermissions(value: unknown): McpAppPermission[] | undefined {
  if (!isPlainRecord(value)) {
    return undefined
  }
  const granted = PERMISSION_KEYS.filter((key) => isPlainRecord(value[key]))
  return granted.length > 0 ? granted : undefined
}

/** Content blocks MCP defines; anything else would make the app SDK reject the whole result. */
function isMcpContentBlock(block: unknown): boolean {
  if (!isPlainRecord(block) || typeof block.type !== 'string') {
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
        isPlainRecord(block.resource) &&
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
  if (!isPlainRecord(value)) {
    return null
  }
  const content =
    typeof value.content === 'string'
      ? [{ type: 'text', text: value.content }]
      : Array.isArray(value.content)
        ? value.content.filter(isMcpContentBlock)
        : []
  return {
    content,
    ...(isPlainRecord(value.structuredContent)
      ? { structuredContent: value.structuredContent }
      : {}),
    ...(value.isError === true ? { isError: true } : {}),
    ...(isPlainRecord(value._meta) ? { _meta: value._meta } : {})
  }
}
