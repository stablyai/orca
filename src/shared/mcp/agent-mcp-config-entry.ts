// One MCP server entry as an agent's own config (or a pasted config) spells it, read into Orca's
// server shape. An entry Orca can't carry faithfully reads as null, so it stays in the agent.
import {
  BOT_TOOL_NAME_PATTERN,
  BotToolServerSchema,
  botToolNameFrom,
  botToolNameFromCommand,
  type BotToolServer
} from '../bot-tools'

/**
 * - `mcp-json`: the `mcpServers` family (Claude Code, Cursor, Copilot, Droid, Amp).
 * - `pasted-json`: `mcp-json` as pasted from any client's docs, also in Cline's and Python clients'
 *   spellings (`streamableHttp`, `streamable_http`, per-tool `autoApprove` / `alwaysAllow`).
 * - `pi-json`: Pi's `mcpServers`, which also expands leading `!command` values.
 * - `gemini`: like `mcp-json`, but a bare `url` is SSE and `httpUrl` is streamable HTTP.
 * - `opencode-v1` / `opencode-v2`: `type: local|remote`, the command as one array, `environment`.
 * - `codex-toml` / `grok-toml`: `[mcp_servers.<name>]` tables.
 * - `vibe-toml`: Mistral Vibe's `[[mcp_servers]]` entries, each naming itself, read keyed by name.
 */
export type AgentMcpConfigDialect =
  | 'mcp-json'
  | 'pasted-json'
  | 'pi-json'
  | 'gemini'
  | 'opencode-v1'
  | 'opencode-v2'
  | 'codex-toml'
  | 'grok-toml'
  | 'vibe-toml'

export type AgentMcpConfigEntry = {
  /** The entry's key in the agent's config, as written there. */
  configName: string
  server: BotToolServer
  /** The agent keeps the entry but doesn't start it. */
  disabled: boolean
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

/** A string map, undefined when absent, null when any value isn't a string. */
function stringMap(value: unknown): Record<string, string> | undefined | null {
  if (value === undefined) {
    return undefined
  }
  const entries = record(value)
  if (!entries) {
    return null
  }
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(entries)) {
    if (typeof item !== 'string') {
      return null
    }
    out[key] = item
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function stringList(value: unknown): string[] | null {
  if (value === undefined) {
    return []
  }
  return Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : null
}

/** Orca's server names are narrower than agents' keys (`my.server`, `My Server`). */
function mcpServerNameFromConfigName(configName: string, fields: ServerFields): string {
  if (BOT_TOOL_NAME_PATTERN.test(configName)) {
    return configName
  }
  const cleaned = configName
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '')
    .replace(/-+$/, '')
    .slice(0, 64)
  if (BOT_TOOL_NAME_PATTERN.test(cleaned)) {
    return cleaned
  }
  return 'url' in fields
    ? botToolNameFrom(fields.url)
    : botToolNameFromCommand([fields.command, ...fields.args])
}

type ServerFields =
  | { url: string; headers?: Record<string, string> }
  | { command: string; args: string[]; env?: Record<string, string> }

function remoteFields(url: unknown, headers: unknown): ServerFields | null {
  const headerMap = stringMap(headers)
  if (typeof url !== 'string' || headerMap === null) {
    return null
  }
  return { url, ...(headerMap ? { headers: headerMap } : {}) }
}

function commandFields(command: unknown, args: unknown, env: unknown): ServerFields | null {
  const argList = stringList(args)
  const envMap = stringMap(env)
  if (typeof command !== 'string' || argList === null || envMap === null) {
    return null
  }
  return { command, args: argList, ...(envMap ? { env: envMap } : {}) }
}

// Keys each dialect may hold beside the ones read into Orca's shape. Anything else (tool filters,
// OAuth clients, token files, working folders, exposure) changes what the server does, so the
// entry stays in its agent rather than being moved without it.
const MCP_JSON_HARMLESS_KEYS = new Set([
  'type',
  'transport',
  'enabled',
  'disabled',
  'timeout',
  'description'
])
const MCP_JSON_READ_KEYS = new Set([
  'command',
  'args',
  'env',
  'url',
  'httpUrl',
  'serverUrl',
  'headers'
])
// Per-tool approvals only skip prompts, so dropping them only adds prompts.
const PER_TOOL_APPROVAL_KEYS = ['autoApprove', 'alwaysAllow']

const HARMLESS_KEYS: Record<AgentMcpConfigDialect, ReadonlySet<string>> = {
  'mcp-json': MCP_JSON_HARMLESS_KEYS,
  'pasted-json': new Set([...MCP_JSON_HARMLESS_KEYS, ...PER_TOOL_APPROVAL_KEYS]),
  'pi-json': MCP_JSON_HARMLESS_KEYS,
  gemini: new Set(['type', 'timeout', 'description', 'trust']),
  'opencode-v1': new Set(['type', 'enabled', 'timeout']),
  'opencode-v2': new Set(['type', 'disabled', 'timeout']),
  'codex-toml': new Set([
    'enabled',
    'startup_timeout_sec',
    'startup_timeout_ms',
    'tool_timeout_sec'
  ]),
  'grok-toml': new Set([
    'type',
    'enabled',
    'startup_timeout_sec',
    'tool_timeout_sec',
    'tool_timeouts'
  ]),
  // Not `prompt`, `sampling_enabled`, `cwd` or `disabled_tools`: each changes what the server does.
  'vibe-toml': new Set(['name', 'transport', 'disabled', 'startup_timeout_sec', 'tool_timeout_sec'])
}

const READ_KEYS: Record<AgentMcpConfigDialect, ReadonlySet<string>> = {
  'mcp-json': MCP_JSON_READ_KEYS,
  'pasted-json': MCP_JSON_READ_KEYS,
  'pi-json': MCP_JSON_READ_KEYS,
  gemini: new Set(['command', 'args', 'env', 'url', 'httpUrl', 'headers']),
  'opencode-v1': new Set(['command', 'environment', 'url', 'headers']),
  'opencode-v2': new Set(['command', 'environment', 'url', 'headers']),
  'codex-toml': new Set(['command', 'args', 'env', 'url', 'http_headers']),
  'grok-toml': new Set(['command', 'args', 'env', 'url', 'headers']),
  'vibe-toml': new Set(['command', 'args', 'env', 'url', 'headers', 'auth'])
}

function carriesEveryKey(entry: Record<string, unknown>, dialect: AgentMcpConfigDialect): boolean {
  return Object.entries(entry).every(
    ([key, value]) =>
      READ_KEYS[dialect].has(key) ||
      HARMLESS_KEYS[dialect].has(key) ||
      // Copilot writes `tools: ["*"]` for "every tool".
      (key === 'tools' && Array.isArray(value) && value.length === 1 && value[0] === '*')
  )
}

// Values the agent fills in from its environment or a command when it starts: `${VAR}` (Claude,
// Cursor's `${env:VAR}`, Pi), OpenCode's `{env:VAR}` / `{file:path}`, Gemini's `$VAR`, Pi's `!command`.
function substitutes(value: string, dialect: AgentMcpConfigDialect): boolean {
  return (
    /\$\{[^}]*\}|\{(env|file):[^}]*\}/.test(value) ||
    (dialect === 'gemini' && /\$[A-Za-z_]/.test(value)) ||
    (dialect === 'pi-json' && value.startsWith('!'))
  )
}

function fieldsSubstitute(fields: ServerFields, dialect: AgentMcpConfigDialect): boolean {
  const values =
    'url' in fields
      ? [fields.url, ...Object.values(fields.headers ?? {})]
      : [fields.command, ...fields.args, ...Object.values(fields.env ?? {})]
  return values.some((value) => substitutes(value, dialect))
}

// Only pasted configs read other clients' spellings; agent files keep their agents' documented ones.
const isStreamableHttp = (type: unknown, dialect: AgentMcpConfigDialect): boolean =>
  type === undefined ||
  type === 'http' ||
  type === 'streamable-http' ||
  (dialect === 'pasted-json' && (type === 'streamableHttp' || type === 'streamable_http'))

function mcpJsonFields(entry: Record<string, unknown>, dialect: AgentMcpConfigDialect) {
  const type = entry.type ?? entry.transport
  if (typeof entry.command === 'string') {
    // `local` is Copilot's name for stdio.
    return type === undefined || type === 'stdio' || type === 'local'
      ? commandFields(entry.command, entry.args, entry.env)
      : null
  }
  if (entry.httpUrl !== undefined) {
    // Untyped httpUrl keeps Gemini's precedence over url (pasted Gemini configs). Outside Gemini, a
    // typed entry that also has url is left in its agent, which would connect to that url.
    const readsHttpUrl =
      type === undefined ||
      (isStreamableHttp(type, dialect) &&
        (dialect === 'gemini' || (entry.url ?? entry.serverUrl) === undefined))
    return readsHttpUrl ? remoteFields(entry.httpUrl, entry.headers) : null
  }
  // Gemini reads a bare `url` as SSE; Orca's servers speak streamable HTTP only.
  if (dialect === 'gemini' && type !== 'http') {
    return null
  }
  // Cline and Roo/Kilo, whose configs carry per-tool approvals, also read a bare `url` as SSE.
  if (
    dialect === 'pasted-json' &&
    type === undefined &&
    PER_TOOL_APPROVAL_KEYS.some((key) => key in entry)
  ) {
    return null
  }
  return isStreamableHttp(type, dialect)
    ? remoteFields(entry.url ?? entry.serverUrl, entry.headers)
    : null
}

function openCodeFields(entry: Record<string, unknown>): ServerFields | null {
  if (entry.type === 'remote') {
    return remoteFields(entry.url, entry.headers)
  }
  const command = stringList(entry.command)
  if (entry.type !== 'local' || !command || command.length === 0) {
    return null
  }
  const [program, ...args] = command
  return commandFields(program, args, entry.environment)
}

function tomlFields(entry: Record<string, unknown>, dialect: AgentMcpConfigDialect) {
  if (typeof entry.command === 'string') {
    return entry.type === undefined || entry.type === 'stdio'
      ? commandFields(entry.command, entry.args, entry.env)
      : null
  }
  return isStreamableHttp(entry.type, dialect)
    ? remoteFields(entry.url, dialect === 'codex-toml' ? entry.http_headers : entry.headers)
    : null
}

// Vibe splits a `command` string as a shell would, so only a one-word string reads as written.
function vibeCommandWords(command: unknown): string[] | null {
  if (typeof command === 'string') {
    return /[\s"'\\]/.test(command) ? null : [command]
  }
  return stringList(command)
}

// Both HTTP transports speak streamable HTTP in Vibe. Only static headers carry over: an API key
// read from the environment or an OAuth login stays with Vibe.
function vibeFields(entry: Record<string, unknown>): ServerFields | null {
  if (entry.transport === 'stdio') {
    const words = vibeCommandWords(entry.command)
    const args = stringList(entry.args)
    if (!words || words.length === 0 || !args) {
      return null
    }
    const [program, ...rest] = words
    return commandFields(program, [...rest, ...args], entry.env)
  }
  if (entry.transport !== 'http' && entry.transport !== 'streamable-http') {
    return null
  }
  const auth = entry.auth === undefined ? {} : record(entry.auth)
  const staticHeaders =
    auth !== null &&
    (auth.type === undefined || auth.type === 'static') &&
    Object.keys(auth).every((key) => key === 'type' || key === 'headers') &&
    (entry.headers === undefined || auth.headers === undefined)
  return staticHeaders ? remoteFields(entry.url, entry.headers ?? auth.headers) : null
}

function entryFields(entry: Record<string, unknown>, dialect: AgentMcpConfigDialect) {
  if (!carriesEveryKey(entry, dialect)) {
    return null
  }
  switch (dialect) {
    case 'opencode-v1':
    case 'opencode-v2':
      return openCodeFields(entry)
    case 'codex-toml':
    case 'grok-toml':
      return tomlFields(entry, dialect)
    case 'vibe-toml':
      return vibeFields(entry)
    case 'mcp-json':
    case 'pasted-json':
    case 'pi-json':
    case 'gemini':
      return mcpJsonFields(entry, dialect)
  }
}

/** Whether the agent keeps the entry but doesn't start it, whether or not Orca can carry it. */
export function agentMcpConfigEntryDisabled(
  entry: Record<string, unknown>,
  dialect: AgentMcpConfigDialect
): boolean {
  return dialect === 'opencode-v2'
    ? entry.disabled === true
    : entry.enabled === false || entry.disabled === true
}

/**
 * Null when Orca can't run the entry exactly as its agent does: SSE, a key Orca would drop (tool
 * filters, OAuth client, token file, working folder), a value the agent substitutes, a bad value.
 */
export function agentMcpConfigEntry(
  configName: string,
  raw: unknown,
  dialect: AgentMcpConfigDialect
): AgentMcpConfigEntry | null {
  const entry = record(raw)
  const fields = entry ? entryFields(entry, dialect) : null
  if (!entry || !fields || fieldsSubstitute(fields, dialect)) {
    return null
  }
  const parsed = BotToolServerSchema.safeParse({
    name: mcpServerNameFromConfigName(configName, fields),
    ...fields
  })
  return parsed.success
    ? { configName, server: parsed.data, disabled: agentMcpConfigEntryDisabled(entry, dialect) }
    : null
}

function sorted(value: Record<string, string> | undefined): [string, string][] {
  return Object.entries(value ?? {}).sort(([left], [right]) => left.localeCompare(right))
}

/**
 * One server across agents: the same name and the whole definition (URL or command line, headers,
 * environment). Two copies that differ anywhere are two rows, so moving one never drops the other.
 */
export function agentMcpServerMergeKey(configName: string, server: BotToolServer): string {
  return JSON.stringify(
    'url' in server
      ? [configName, 'url', server.url, sorted(server.headers)]
      : [configName, 'command', server.command, server.args, sorted(server.env)]
  )
}

const ORCA_LAUNCHER = /(^|[\\/])orca(-[a-z]+)?(\.(cmd|exe))?$/i

export const hasOrcaBridgeWords = (words: readonly string[]): boolean =>
  words.some(
    (word, index) =>
      ORCA_LAUNCHER.test(word) &&
      words[index + 1] === 'mcp' &&
      (words[index + 2] === 'connect' || words[index + 2] === 'exec')
  )

/** Whether the server runs Orca's own `orca mcp connect` / `orca mcp exec` bridge command. */
export function hasOrcaBridgeCommand(server: BotToolServer): boolean {
  if ('url' in server) {
    return false
  }
  return hasOrcaBridgeWords([server.command, ...server.args])
}

/**
 * An entry Orca keeps in an agent's file itself: the `orca mcp connect` / `orca mcp exec` bridge,
 * possibly behind `cmd /c`, which pins Orca's data folder. Never listed as the agent's own.
 */
export function isOrcaOwnedAgentMcpServer(server: BotToolServer): boolean {
  if ('url' in server) {
    return false
  }
  return server.env?.ORCA_USER_DATA_PATH !== undefined || hasOrcaBridgeCommand(server)
}
