import {
  botToolNameFrom,
  botToolNameFromCommand,
  BotToolServerSchema,
  freeBotToolName,
  botToolInputError,
  type BotToolServer
} from './bot-tools'
import { extractLeadingEnvAssignments } from './shell/launch/command-environment'
import {
  tokenizeCustomCommandTemplate,
  type TokenizeCustomCommandResult
} from './source-control/ai/generation/commit-message-prompt'
import { HostCopyError } from './host-copy/host-copy-error'
import { toolInputHostCopyText, type ToolInputHostCopyCode } from './host-copy/tool-input-host-copy'
import type { CopyTranslate } from './i18n/english-translate'
import { repeatedJsonKeys } from './json/repeated-json-keys'
import { createScanner, parse as parseJsonc, type ParseError } from 'jsonc-parser'
import {
  agentMcpConfigEntry,
  agentMcpServerMergeKey,
  record,
  type AgentMcpConfigEntry
} from './mcp/agent-mcp-config-entry'
import {
  McpAddCommandError,
  mcpAddCommandKind,
  parseMcpAddCommand
} from './mcp/mcp-add-command-paste'

type PastedServer = {
  server: BotToolServer
  namedByPaste: boolean
  /** Has a JSON key of its own, so it stays even when another key repeats its definition. */
  keyed?: boolean
  /** Its name as the paste writes it, empty for a lone entry; null when Orca made one up. */
  configName: string | null
  disabled?: boolean
}

/** In the reader's words; without `t` (the host) in English, with the code a phone words. */
function pasteRefusal(code: ToolInputHostCopyCode, t: CopyTranslate | undefined): Error {
  return t ? new Error(toolInputHostCopyText(code, t)) : new HostCopyError(code)
}

/** Throws when the paste is no server; see `pasteRefusal` for the words. */
export function parseBotToolPaste(
  source: string,
  platform: NodeJS.Platform,
  t?: CopyTranslate
): BotToolServer {
  return readPastedServer(source, platform, t).server
}

function readPastedServer(
  source: string,
  platform: NodeJS.Platform,
  t: CopyTranslate | undefined
): PastedServer {
  const text = source.trim()
  if (/^[{[]/.test(text)) {
    throw pasteRefusal('toolPasteNotConfig', t)
  }
  if (/^https?:|^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    const result = BotToolServerSchema.safeParse({ name: botToolNameFrom(text), url: text })
    if (!result.success) {
      throw pasteRefusal('toolPasteBadUrl', t)
    }
    return { server: result.data, namedByPaste: false, configName: null }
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
    return { ...mcpAddLineServer(line, parsed, backslashEscapes, t), namedByPaste: true }
  }
  if (
    line === null ||
    !parsed?.ok ||
    parsed.spans.some((span) => span.divergesFromShell) ||
    // Why: Orca runs the command without a shell, so `$TOKEN` would reach the server as those letters.
    expandsVariable(line, backslashEscapes)
  ) {
    throw pasteRefusal('toolPasteBadCommand', t)
  }
  const {
    env,
    rest: [command, ...args]
  } = extractLeadingEnvAssignments(parsed.tokens)
  const input = {
    name: botToolNameFromCommand([command, ...args]),
    command: command ?? '',
    args,
    env: Object.entries(env ?? {}).map(([key, value]) => ({ key, value }))
  }
  const error = botToolInputError(input, platform)
  if (error) {
    throw pasteRefusal(error, t)
  }
  return {
    server: { name: input.name, command: input.command, args, ...(env ? { env } : {}) },
    namedByPaste: false,
    configName: null
  }
}

function skipLeadingJsonComments(text: string): string {
  const scanner = createScanner(text, true)
  scanner.scan()
  return text.slice(scanner.getTokenOffset())
}

/** Told of each entry the paste names that isn't added, or that its own config has switched off, by
 *  the paste's own name for it: one Orca makes up may hold a key from the entry's arguments. */
type OnLeftOut = (name: string) => void

function pastedConfigServers(text: string, onLeftOut: OnLeftOut): AgentMcpConfigEntry[] | null {
  const errors: ParseError[] = []
  // Close copied entries on a new line so a trailing // comment cannot swallow the brace.
  const json = text.startsWith('"') ? `{${text}\n}` : text
  const root = record(parseJsonc(json, errors, { allowTrailingComma: true }))
  if (errors.length > 0 || root === null) {
    return null
  }
  repeatedJsonKeys(json).forEach(onLeftOut)
  const readAll = (entries: object) =>
    Object.entries(entries).flatMap(([name, entry]) => {
      const read = agentMcpConfigEntry(name, entry, 'pasted-json')
      if (!read) {
        onLeftOut(name)
      }
      return read ? [read] : []
    })
  const block = root.mcpServers ?? root.servers
  if (block !== undefined) {
    // Only the first block is read.
    Object.keys(record(root.mcpServers && root.servers) ?? {}).forEach(onLeftOut)
    const entries = record(block)
    return entries && readAll(entries)
  }
  const single = agentMcpConfigEntry('', root, 'pasted-json')
  return single ? [single] : readAll(root)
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
    if (
      backslashEscapes &&
      char === '\\' &&
      index + 1 < line.length &&
      (quote === null || '$`"\\'.includes(line[index + 1]!))
    ) {
      index += 1
      continue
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
  t: CopyTranslate | undefined
): AgentMcpConfigEntry {
  if (
    parsed.spans.some((span) => span.divergesFromShell) ||
    expandsVariable(line, backslashEscapes)
  ) {
    throw pasteRefusal('mcpPasteBadCommand', t)
  }
  try {
    return parseMcpAddCommand(parsed.tokens)
  } catch (error) {
    const unsupported = error instanceof McpAddCommandError && error.reason === 'unsupported'
    throw pasteRefusal(unsupported ? 'mcpPasteUnsupported' : 'mcpPasteBadAddCommand', t)
  }
}

/**
 * The servers a Custom server paste names: a URL, a start command, an `mcpServers` JSON block
 * (or one entry of it), or `claude mcp add` / `claude mcp add-json` / `codex mcp add` lines.
 * Names the paste chose (JSON keys, `mcp add` names) are last-wins; a name Orca made up from a URL,
 * a command or a JSON key it can't use as is never replaces or gets replaced, it takes a free `-N`
 * suffix. Throws when it names none.
 */
export function parseMcpServersPaste(
  source: string,
  platform: NodeJS.Platform,
  t?: CopyTranslate,
  onLeftOut: OnLeftOut = () => {},
  /** Told of each server that has no name of its own, so Orca made one up. */
  onNameMade: (server: BotToolServer) => void = () => {}
): BotToolServer[] {
  const text = source.trim()
  let servers: PastedServer[]
  const config = skipLeadingJsonComments(text)
  // A quoted executable path (a Windows "Program Files" one) is a command, not a JSON fragment.
  if (config.startsWith('{') || /^"[^"\\]*"\s*:/.test(config)) {
    const read = pastedConfigServers(config, onLeftOut)
    if (read === null) {
      throw pasteRefusal('mcpPasteBadJson', t)
    }
    servers = read.map((entry) => ({
      ...entry,
      namedByPaste: entry.configName === entry.server.name,
      keyed: true
    }))
  } else {
    servers = joinLineContinuations(text, platform !== 'win32')
      .map((line) => line.trim().replace(/^\$\s+/, ''))
      .filter((line) => line !== '' && !line.startsWith('#'))
      .map((line) => readPastedServer(line, platform, t))
  }
  const named = servers.filter(({ namedByPaste }) => namedByPaste)
  const chosen = new Map(named.map(({ server }) => [server.name, server]))
  const taken = new Set(chosen.keys())
  const seen = new Set([...chosen.values()].map((server) => agentMcpServerMergeKey('', server)))
  const kept: BotToolServer[] = []
  const keep = (server: BotToolServer, configName: string | null): void => {
    kept.push(server)
    // One without a letter or digit gives no name (`mcpServerNameFromConfigName`).
    if (!/[a-z\d]/i.test(configName ?? '')) {
      onNameMade(server)
    }
  }
  for (const { server, namedByPaste, keyed, configName, disabled } of servers) {
    const replaced = namedByPaste && chosen.get(server.name) !== server
    if (configName !== null && (replaced || disabled)) {
      onLeftOut(configName)
    }
    if (namedByPaste) {
      if (chosen.get(server.name) === server) {
        keep(server, configName)
      }
      continue
    }
    // Why: `mcp-remote <url>` or two URLs on one host make the same name for different servers.
    const key = agentMcpServerMergeKey('', server)
    if (keyed || !seen.has(key)) {
      seen.add(key)
      const name = freeBotToolName(server.name, taken)
      taken.add(name)
      keep({ ...server, name }, configName)
    }
  }
  if (kept.length === 0) {
    throw pasteRefusal('mcpPasteNone', t)
  }
  return kept
}
