import {
  isMcpConfigInspectionFieldWithinLimit,
  isMcpConfigInspectionNameWithinLimit,
  MCP_CONFIG_INSPECTION_MAX_ENV_FIELDS
} from './mcp-config-inspection-limits'
import type { McpServerIssueCode, McpServerSummary, McpServerTransport } from './mcp-config'

const SENSITIVE_ENV_KEY_PATTERN =
  /(api[_-]?key|auth|bearer|cookie|credential|password|private[_-]?key|secret|session|token)/i
const SENSITIVE_ENV_VALUE_PATTERN =
  /(sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|xox[baprse]-[A-Za-z0-9-]{12,})/

type BoundedString = { value?: string; oversized: boolean }
type BoundedEnv = { value?: Record<string, string>; oversized: boolean }

export function summarizeMcpServer(name: string, entry: unknown): McpServerSummary {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return invalidServer(name, 'Server entry must be an object.', 'entry-not-object')
  }

  const raw = entry as Record<string, unknown>
  const command = readCommand(raw)
  const url = readUrl(raw)
  const env = inspectMcpEnv(raw.env)
  if (command.oversized) {
    return invalidServer(
      name,
      'Command exceeds the MCP inspection field limit.',
      'command-too-long'
    )
  }
  if (url.oversized) {
    return invalidServer(name, 'URL exceeds the MCP inspection field limit.', 'url-too-long')
  }
  if (env.oversized) {
    return invalidServer(
      name,
      'Environment exceeds the MCP inspection field limits.',
      'env-too-large'
    )
  }

  const transport = resolveTransport(raw, command.value, url.value)
  const enabled = raw.enabled !== false && raw.disabled !== true
  if (transport === 'unknown') {
    return invalidServer(name, 'Missing command or URL.', 'missing-command-or-url', env.value)
  }
  if (transport === 'http' && !url.value) {
    return invalidServer(name, 'Missing URL.', 'missing-url', env.value, transport)
  }
  if (transport === 'stdio' && !command.value) {
    return invalidServer(name, 'Missing command.', 'missing-command', env.value, transport)
  }

  return {
    name,
    transport,
    status: enabled ? 'enabled' : 'disabled',
    command: transport === 'stdio' ? command.value : undefined,
    url: transport === 'http' ? url.value : undefined,
    env: env.value
  }
}

function inspectMcpEnv(env: unknown): BoundedEnv {
  if (!env || typeof env !== 'object' || Array.isArray(env)) {
    return { oversized: false }
  }

  const masked: Record<string, string> = {}
  let fields = 0
  for (const key in env) {
    if (!Object.hasOwn(env, key)) {
      continue
    }
    fields += 1
    if (
      fields > MCP_CONFIG_INSPECTION_MAX_ENV_FIELDS ||
      !isMcpConfigInspectionNameWithinLimit(key)
    ) {
      return { oversized: true }
    }
    const rawValue = (env as Record<string, unknown>)[key]
    const value = typeof rawValue === 'string' ? rawValue : String(rawValue)
    if (!isMcpConfigInspectionFieldWithinLimit(value)) {
      return { oversized: true }
    }
    masked[key] =
      SENSITIVE_ENV_KEY_PATTERN.test(key) || SENSITIVE_ENV_VALUE_PATTERN.test(value)
        ? '••••••••'
        : value
  }
  return { value: masked, oversized: false }
}

function readCommand(raw: Record<string, unknown>): BoundedString {
  const value =
    typeof raw.command === 'string'
      ? raw.command
      : Array.isArray(raw.command) && typeof raw.command[0] === 'string'
        ? raw.command[0]
        : undefined
  return boundedString(value)
}

function readUrl(raw: Record<string, unknown>): BoundedString {
  for (const candidate of [raw.url, raw.httpUrl, raw.serverUrl]) {
    if (typeof candidate !== 'string') {
      continue
    }
    const bounded = boundedString(candidate)
    if (bounded.oversized || bounded.value) {
      return bounded
    }
  }
  return { oversized: false }
}

function boundedString(value: string | undefined): BoundedString {
  if (value !== undefined && !isMcpConfigInspectionFieldWithinLimit(value)) {
    return { oversized: true }
  }
  return { value: value?.trim() || undefined, oversized: false }
}

function invalidServer(
  name: string,
  issue: string,
  issueCode: McpServerIssueCode,
  env?: Record<string, string>,
  transport: McpServerTransport = 'unknown'
): McpServerSummary {
  return { name, transport, status: 'invalid', env, issue, issueCode }
}

function readExplicitTransport(raw: Record<string, unknown>): string | undefined {
  for (const candidate of [raw.type, raw.transport]) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim()
    }
  }
  return undefined
}

function resolveTransport(
  raw: Record<string, unknown>,
  command: string | undefined,
  url: string | undefined
): McpServerTransport {
  const type = readExplicitTransport(raw)
  if (type === 'stdio' || type === 'local') {
    return 'stdio'
  }
  if (
    type === 'http' ||
    type === 'streamable-http' ||
    type === 'streamableHttp' ||
    type === 'streamable_http' ||
    type === 'sse' ||
    type === 'remote' ||
    url
  ) {
    return 'http'
  }
  return command ? 'stdio' : 'unknown'
}
