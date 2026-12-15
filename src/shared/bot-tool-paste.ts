import {
  botToolNameFrom,
  BotToolServerSchema,
  botToolInputError,
  type BotToolServer
} from './bot-tools'
import { extractLeadingEnvAssignments } from './shell/launch/command-environment'
import {
  tokenizeCustomCommandTemplate,
  type TokenizeCustomCommandResult
} from './source-control/ai/generation/commit-message-prompt'
import { englishTranslate, type CopyTranslate } from './i18n/english-translate'
import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import {
  agentMcpConfigEntry,
  type AgentMcpConfigDialect,
  type AgentMcpConfigEntry
} from './mcp/agent-mcp-config-entry'
import {
  McpAddCommandError,
  mcpAddCommandKind,
  parseMcpAddCommand
} from './mcp/mcp-add-command-paste'

/** Throws in the reader's words (English for main and the CLI) when the paste is no server. */
export function parseBotToolPaste(
  source: string,
  platform: NodeJS.Platform,
  t: CopyTranslate = englishTranslate
): BotToolServer {
  const text = source.trim()
  if (/^[{[]/.test(text)) {
    throw new Error(
      t(
        'bots.tools.paste.notConfig',
        'Paste a server URL or start command, or enter the configuration in Edit details.'
      )
    )
  }
  if (/^https?:|^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    const result = BotToolServerSchema.safeParse({ name: botToolNameFrom(text), url: text })
    if (!result.success) {
      throw new Error(
        t('bots.tools.paste.badUrl', 'Use an HTTP or HTTPS URL without embedded credentials.')
      )
    }
    return result.data
  }
  const backslashEscapes = platform !== 'win32'
  const lines = joinLineContinuations(text, backslashEscapes)
  const line = lines.length === 1 && !/[\r\n]/.test(lines[0]) ? lines[0] : null
  const parsed =
    line !== null
      ? tokenizeCustomCommandTemplate(line, backslashEscapes ? 'escape' : 'literal')
      : null
  // A `claude mcp add` / `codex mcp add` line describes a server, not a program to run.
  if (line !== null && parsed?.ok && mcpAddCommandKind(parsed.tokens) !== null) {
    return mcpAddLineServer(line, parsed, backslashEscapes, t)
  }
  if (!parsed?.ok || parsed.spans.some((span) => span.divergesFromShell)) {
    throw new Error(
      t(
        'bots.tools.paste.badCommand',
        'Use a single start command with balanced quotes, or enter the details manually. Shell expressions are not supported.'
      )
    )
  }
  const {
    env,
    rest: [command, ...args]
  } = extractLeadingEnvAssignments(parsed.tokens)
  const input = {
    name: botToolNameFrom([command, ...args].join(' ')),
    command: command ?? '',
    args,
    env: Object.entries(env ?? {}).map(([key, value]) => ({ key, value }))
  }
  const error = botToolInputError(input, platform, t)
  if (error) {
    throw new Error(error)
  }
  return { name: input.name, command: input.command, args, ...(env ? { env } : {}) }
}

function pastedConfigServers(text: string): AgentMcpConfigEntry[] | null {
  const errors: ParseError[] = []
  // A copied `"name": {…}` fragment is the inside of an mcpServers block.
  const raw: unknown = parseJsonc(text.startsWith('"') ? `{${text}}` : text, errors, {
    allowTrailingComma: true
  })
  if (errors.length > 0 || typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null
  }
  const root = Object.fromEntries(Object.entries(raw))
  const block = root.mcpServers ?? root.servers
  if (block !== undefined) {
    const servers = record(block)
    return servers ? serverEntries(servers, 'pasted-json') : null
  }
  const single = agentMcpConfigEntry('', root, 'pasted-json')
  if (single) {
    return [single]
  }
  // A server keyed `mcp` or `amp.mcpServers` itself still reads as that server.
  const named = serverEntries(root, 'pasted-json')
  return named.length > 0 ? named : agentSettingsServers(root)
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

function serverEntries(
  block: Record<string, unknown> | null,
  dialect: AgentMcpConfigDialect
): AgentMcpConfigEntry[] {
  return Object.entries(block ?? {}).flatMap(([name, entry]) => {
    const read = agentMcpConfigEntry(name, entry, dialect)
    return read ? [read] : []
  })
}

/** Amp's and OpenCode's server blocks, read as Orca reads those agents' own files. */
function agentSettingsServers(root: Record<string, unknown>): AgentMcpConfigEntry[] {
  const openCode = record(root.mcp)
  // OpenCode 2.x nests servers in `mcp.servers`; a 1.x server named "servers" has a `type`.
  const nested = record(openCode?.servers)
  return [
    ...serverEntries(record(root['amp.mcpServers']), 'pasted-json'),
    ...(nested && typeof nested.type !== 'string'
      ? serverEntries(nested, 'opencode-v2')
      : serverEntries(openCode, 'opencode-v1'))
  ]
}

/** A `$NAME` the shell would fill in: anywhere outside single quotes, respecting double quotes and escapes. */
function expandsVariable(line: string, backslashEscapes: boolean): boolean {
  let quote: "'" | '"' | null = null
  for (let index = 0; index < line.length; index++) {
    const char = line[index]
    if (quote === "'") {
      if (char === "'") {
        quote = null
      }
      continue
    }
    if (backslashEscapes && char === '\\' && index + 1 < line.length) {
      if (quote === null || '$`"\\'.includes(line[index + 1]!)) {
        index += 1
        continue
      }
    }
    if (quote === '"') {
      if (char === '"') {
        quote = null
      } else if (char === '$' && /[A-Za-z_]/.test(line[index + 1] ?? '')) {
        return true
      }
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
    } else if (char === '$' && /[A-Za-z_]/.test(line[index + 1] ?? '')) {
      return true
    }
  }
  return false
}

/**
 * The pasted lines with each trailing-backslash continuation joined where a POSIX shell joins it:
 * not after an escaping backslash, inside single quotes or on a whole-line `#` comment. Windows
 * keeps backslashes literal and joins only a standalone ` \` or one before an indented line, as in
 * bash-style docs snippets, so a path ending in a separator (`C:\srv\`) stays a path.
 */
function joinLineContinuations(text: string, backslashEscapes: boolean): string[] {
  const lines = text.split(/\r?\n/)
  const joined: string[] = []
  let pending = ''
  let quote: "'" | '"' | null = null
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex]
    if (pending === '' && line.trim().startsWith('#')) {
      joined.push(line)
      continue
    }
    let continues = false
    // Only a line ending in a backslash can continue, so only its quotes need reading.
    if (line.endsWith('\\')) {
      for (let index = 0; index < line.length; index++) {
        const char = line[index]
        if (quote === "'") {
          if (char === "'") {
            quote = null
          }
        } else if (char === '\\') {
          if (index === line.length - 1) {
            const next = lines[lineIndex + 1]
            continues =
              next !== undefined && (backslashEscapes || /(^|\s)\\$/.test(line) || /^\s/.test(next))
          } else if (backslashEscapes) {
            index += 1
          }
        } else if (char === quote) {
          quote = null
        } else if (quote === null && (char === "'" || char === '"')) {
          quote = char
        }
      }
    }
    if (continues) {
      pending += line.slice(0, -1)
      continue
    }
    joined.push(pending + line)
    pending = ''
    quote = null
  }
  return joined
}

function mcpAddLineServer(
  line: string,
  parsed: Extract<TokenizeCustomCommandResult, { ok: true }>,
  backslashEscapes: boolean,
  t: CopyTranslate
): BotToolServer {
  if (
    parsed.spans.some((span) => span.divergesFromShell) ||
    expandsVariable(line, backslashEscapes)
  ) {
    throw new Error(
      t(
        'mcpServers.paste.badCommand',
        'Put the values themselves in the mcp add command: Orca can’t fill in $VARIABLES or other shell expressions.'
      )
    )
  }
  try {
    return parseMcpAddCommand(parsed.tokens).server
  } catch (error) {
    if (error instanceof McpAddCommandError && error.reason === 'unsupported') {
      throw new Error(
        t(
          'mcpServers.paste.unsupported',
          'Orca can’t add this server as written: it uses SSE, its own OAuth client, or a value read from the environment.'
        )
      )
    }
    throw new Error(
      t('mcpServers.paste.badAddCommand', 'Check the mcp add command: a name and a URL or command.')
    )
  }
}

/**
 * The servers a Custom server paste names: a URL, a start command, an `mcpServers` JSON block
 * (or one entry of it), Amp's or OpenCode's server block, or `claude mcp add` /
 * `claude mcp add-json` / `codex mcp add` lines.
 * Later servers with a name already taken replace the earlier one. Throws when it names none.
 */
export function parseMcpServersPaste(
  source: string,
  platform: NodeJS.Platform,
  t: CopyTranslate = englishTranslate
): BotToolServer[] {
  const text = source.trim()
  let servers: BotToolServer[]
  // A quoted executable path (a Windows "Program Files" one) is a command, not a JSON fragment.
  if (text.startsWith('{') || /^"[^"\\]*"\s*:/.test(text)) {
    const read = pastedConfigServers(text)
    if (read === null) {
      throw new Error(t('mcpServers.paste.badJson', 'Check the pasted JSON: it doesn’t parse.'))
    }
    servers = read.map((entry) => entry.server)
  } else {
    servers = joinLineContinuations(text, platform !== 'win32')
      .map((line) => line.trim().replace(/^\$\s+/, ''))
      .filter((line) => line !== '' && !line.startsWith('#'))
      .map((line) => parseBotToolPaste(line, platform, t))
  }
  const byName = new Map(servers.map((server) => [server.name, server]))
  if (byName.size === 0) {
    throw new Error(
      t(
        'mcpServers.paste.none',
        'Orca found no server it can add. SSE servers, servers with their own OAuth client or tool filters, and values read from the environment (${VAR}) aren’t supported.'
      )
    )
  }
  return [...byName.values()]
}
