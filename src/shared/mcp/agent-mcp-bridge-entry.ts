// Inspects raw agent MCP config entries for tool restrictions and Orca-owned stdio bridges,
// including entries carrying user-added flags or filters that Orca intentionally refuses to import.
import {
  agentMcpConfigEntryDisabled,
  hasOrcaBridgeWords,
  type AgentMcpConfigDialect
} from './agent-mcp-config-entry'

export type RawOrcaBridgeEntry = {
  env?: Record<string, string>
  disabled: boolean
  restricted: boolean
}

const hasNonEmptyOrInvalidList = (value: unknown): boolean =>
  value !== undefined && value !== null && (!Array.isArray(value) || value.length > 0)

const isSet = (value: unknown): boolean => value !== undefined && value !== null

/** Whether a raw agent MCP config entry restricts which tools the server exposes. */
export function hasMcpEntryToolRestriction(entry: Record<string, unknown>): boolean {
  return (
    hasNonEmptyOrInvalidList(entry.disabledTools) ||
    hasNonEmptyOrInvalidList(entry.disabled_tools) ||
    hasNonEmptyOrInvalidList(entry.disallowedTools) ||
    hasNonEmptyOrInvalidList(entry.excludeTools) ||
    isSet(entry.enabledTools) ||
    isSet(entry.enabled_tools) ||
    isSet(entry.allowedTools) ||
    isSet(entry.includeTools) ||
    (Array.isArray(entry.tools) && !(entry.tools.length === 1 && entry.tools[0] === '*'))
  )
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

function stringEntries(value: unknown): Record<string, string> | undefined {
  const entries = record(value)
  if (!entries) {
    return undefined
  }
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(entries)) {
    if (typeof item === 'string') {
      out[key] = item
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * Recognizes an Orca-owned stdio bridge entry even when the user added fields Orca won't import
 * (such as `disabledTools` or `enabledTools`), so delivery can keep its disable/filter intact.
 */
export function rawOrcaBridgeEntry(
  raw: unknown,
  dialect: AgentMcpConfigDialect
): RawOrcaBridgeEntry | null {
  const entry = record(raw)
  if (!entry) {
    return null
  }
  let words: string[]
  let env: Record<string, string> | undefined
  if (dialect === 'opencode-v1' || dialect === 'opencode-v2') {
    const command =
      Array.isArray(entry.command) && entry.command.every((item) => typeof item === 'string')
        ? entry.command
        : null
    if (entry.type !== 'local' || !command || command.length === 0) {
      return null
    }
    words = command
    env = stringEntries(entry.environment)
  } else {
    const type = entry.type ?? entry.transport
    const validType =
      dialect === 'codex-toml' || dialect === 'grok-toml'
        ? type === undefined || type === 'stdio'
        : type === undefined || type === 'stdio' || type === 'local'
    if (!validType || typeof entry.command !== 'string' || entry.command.trim().length === 0) {
      return null
    }
    const args = Array.isArray(entry.args)
      ? entry.args.filter((item): item is string => typeof item === 'string')
      : []
    words = [entry.command, ...args]
    env = stringEntries(entry.env)
  }
  if (env?.ORCA_USER_DATA_PATH === undefined && !hasOrcaBridgeWords(words)) {
    return null
  }
  return {
    ...(env ? { env } : {}),
    disabled: agentMcpConfigEntryDisabled(entry, dialect),
    restricted: hasMcpEntryToolRestriction(entry)
  }
}
