import { isMcpAppRecord } from './mcp-app-protocol'

/** The network origins a view's resource declares, as its `_meta.ui.csp` names them. */
export type McpAppViewCsp = {
  connectDomains?: string[]
  resourceDomains?: string[]
  frameDomains?: string[]
  baseUriDomains?: string[]
}

/** The origins the host admitted, which is what a view is told in `hostCapabilities.sandbox.csp`. */
export type McpAppViewAdmittedCsp = { connectDomains: string[]; resourceDomains: string[] }

const MAX_ORIGINS_PER_LIST = 32
const MAX_ORIGIN_LENGTH = 512
// Characters that would end a source, a directive or the attribute the policy is written into.
const UNSAFE_SOURCE = /[\s;,'"<>\\]/
const WILDCARD_HOST_PREFIX = '*.'
const WILDCARD_PLACEHOLDER = 'orca-wildcard-label.'
const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa']
const IPV4_HOST = /^\d+(\.\d+){3}$/

function isLocalHost(hostname: string): boolean {
  // A trailing dot names the same host, so compare the name without it.
  const name = hostname.replace(/\.+$/, '')
  // Why every IP literal: a view's origins are names; an address is how a page reaches this machine or network.
  return (
    name === 'localhost' ||
    name.startsWith('[') ||
    IPV4_HOST.test(name) ||
    !name.includes('.') ||
    LOCAL_SUFFIXES.some((suffix) => name.endsWith(suffix))
  )
}

/**
 * One declared origin as a policy source, or null when the host does not admit it: only `https`
 * and `wss`, never an address, a local name or anything that could break out of the directive.
 */
export function admitMcpAppViewOrigin(entry: unknown): string | null {
  if (typeof entry !== 'string' || entry.length > MAX_ORIGIN_LENGTH || UNSAFE_SOURCE.test(entry)) {
    return null
  }
  const scheme = /^(https|wss):\/\//.exec(entry)?.[0]
  if (!scheme) {
    return null
  }
  const rest = entry.slice(scheme.length)
  const wildcard = rest.startsWith(WILDCARD_HOST_PREFIX)
  let url: URL
  try {
    url = new URL(scheme + (wildcard ? WILDCARD_PLACEHOLDER + rest.slice(2) : rest))
  } catch {
    return null
  }
  if (url.username || url.password || url.hostname.includes('*')) {
    return null
  }
  const hostname = wildcard ? url.hostname.slice(WILDCARD_PLACEHOLDER.length) : url.hostname
  if (!hostname || isLocalHost(hostname)) {
    return null
  }
  const port = url.port ? `:${url.port}` : ''
  const path = url.pathname === '/' ? '' : url.pathname
  const source = `${url.protocol}//${wildcard ? WILDCARD_HOST_PREFIX : ''}${hostname}${port}${path}`
  // Checked again after parsing: the URL parser decodes what the raw entry only escaped.
  return UNSAFE_SOURCE.test(source) || source.includes('%') ? null : source
}

function admitted(list: unknown): string[] {
  if (!Array.isArray(list)) {
    return []
  }
  const sources = new Set<string>()
  for (const entry of list.slice(0, MAX_ORIGINS_PER_LIST)) {
    const source = admitMcpAppViewOrigin(entry)
    if (source) {
      sources.add(source)
    }
  }
  return [...sources]
}

/** Nested frames and base URIs are never admitted, whatever the resource declares. */
export function admitMcpAppViewCsp(csp: unknown): McpAppViewAdmittedCsp {
  return isMcpAppRecord(csp)
    ? {
        connectDomains: admitted(csp.connectDomains),
        resourceDomains: admitted(csp.resourceDomains)
      }
    : { connectDomains: [], resourceDomains: [] }
}

function directive(name: string, ...sources: (string | readonly string[])[]): string {
  return `${name} ${sources.flat().join(' ')}`.trimEnd()
}

/**
 * The content policy of a view's document. Its script sources follow the specification's
 * reference host, which views are built against; a view runs any inline script anyway, so string
 * evaluation adds nothing to what it can do. Only the admitted origins reach the network.
 */
export function buildMcpAppViewCsp(admittedCsp: McpAppViewAdmittedCsp): string {
  const resources = admittedCsp.resourceDomains
  const connect = admittedCsp.connectDomains
  return [
    "default-src 'none'",
    directive(
      'script-src',
      "'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob: data:",
      resources
    ),
    directive('style-src', "'unsafe-inline' blob: data:", resources),
    directive('img-src', 'data: blob:', resources),
    directive('font-src', 'data: blob:', resources),
    directive('media-src', 'data: blob:', resources),
    directive('connect-src', connect.length > 0 ? connect : "'none'"),
    directive('worker-src', 'blob:', resources),
    "frame-src 'none'",
    'child-src blob:',
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'"
  ].join('; ')
}

/** True when a view needs the network, which some clients cannot give it. */
export function mcpAppViewNeedsNetwork(admittedCsp: McpAppViewAdmittedCsp): boolean {
  return admittedCsp.connectDomains.length > 0 || admittedCsp.resourceDomains.length > 0
}
