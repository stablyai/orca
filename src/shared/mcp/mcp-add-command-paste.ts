// `claude mcp add …`, `claude mcp add-json …` and `codex mcp add …` lines, read the way each CLI
// reads its arguments, into the entry that command would save.
import { parse as parseJsonc, type ParseError } from '../jsonc/jsonc'
import { agentMcpConfigEntry, type AgentMcpConfigEntry } from './agent-mcp-config-entry'

export class McpAddCommandError extends Error {
  constructor(readonly reason: 'unsupported' | 'invalid') {
    super(reason)
  }
}

const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
const HEADER_LINE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+:/
const URL_LIKE = /^https?:\/\//i

function splitLongFlag(token: string): [string, string | undefined] {
  if (!token.startsWith('--')) {
    return [token, undefined]
  }
  const eq = token.indexOf('=')
  return eq === -1 ? [token, undefined] : [token.slice(0, eq), token.slice(eq + 1)]
}

/** The non-empty value of the flag at `index`: its inline `=value` or else the next word. */
function requiredValue(
  tokens: readonly string[],
  index: number,
  inline: string | undefined
): string {
  const value = inline ?? tokens[index + 1]
  if (value === undefined || value === '') {
    throw new McpAddCommandError('invalid')
  }
  return value
}

// A pre-registered OAuth client of the agent's own; Orca signs in with its own client.
function isOAuthClientFlag(flag: string): boolean {
  return flag === '--client-id' || flag === '--client-secret' || flag === '--callback-port'
}

/** The `mcp add` words a pasted line starts with, or null when it is no such line. */
export function mcpAddCommandKind(
  tokens: readonly string[]
): 'claude' | 'claude-json' | 'codex' | null {
  const [cli, mcp, verb] = tokens
  if (mcp !== 'mcp' || (cli !== 'claude' && cli !== 'codex')) {
    return null
  }
  if (verb === 'add') {
    return cli
  }
  return cli === 'claude' && verb === 'add-json' ? 'claude-json' : null
}

function assignment(token: string | undefined): [string, string] {
  if (token === undefined || !ENV_ASSIGNMENT.test(token)) {
    throw new McpAddCommandError('invalid')
  }
  const at = token.indexOf('=')
  return [token.slice(0, at), token.slice(at + 1)]
}

function header(token: string | undefined): [string, string] {
  if (token === undefined || !HEADER_LINE.test(token)) {
    throw new McpAddCommandError('invalid')
  }
  const at = token.indexOf(':')
  return [token.slice(0, at), token.slice(at + 1).trim()]
}

function entry(name: string | undefined, raw: Record<string, unknown>): AgentMcpConfigEntry {
  if (name === undefined) {
    throw new McpAddCommandError('invalid')
  }
  const read = agentMcpConfigEntry(name, raw, 'mcp-json')
  if (!read) {
    throw new McpAddCommandError('unsupported')
  }
  return read
}

// Claude's -e and -H take every value up to the next flag, so the command follows `--`.
function parseClaudeAdd(tokens: readonly string[]): AgentMcpConfigEntry {
  const positional: string[] = []
  const env: Record<string, string> = {}
  const headers: Record<string, string> = {}
  let transport: string | undefined
  let index = 0
  while (index < tokens.length) {
    const token = tokens[index]!
    if (token === '--') {
      positional.push(...tokens.slice(index + 1))
      break
    }
    // Once a command is named, later words are its own arguments; a URL takes no arguments.
    const remoteTarget =
      transport === undefined ? URL_LIKE.test(positional[1] ?? '') : transport !== 'stdio'
    if ((positional.length >= 2 && !remoteTarget) || !token.startsWith('-')) {
      positional.push(token)
      index += 1
      continue
    }
    const [flag, inline] = splitLongFlag(token)
    const value = (): string => {
      const next = requiredValue(tokens, index, inline)
      index += inline === undefined ? 2 : 1
      return next
    }
    const values = (matches: (word: string) => boolean): string[] => {
      const first = requiredValue(tokens, index, inline)
      index += inline === undefined ? 2 : 1
      if (inline !== undefined) {
        return [first]
      }
      const taken = [first]
      while (index < tokens.length && matches(tokens[index]!)) {
        taken.push(tokens[index]!)
        index += 1
      }
      return taken
    }
    switch (flag) {
      case '-t':
      case '--transport':
        transport = value()
        break
      case '-s':
      case '--scope':
        value()
        break
      case '-e':
      case '--env':
        for (const word of values((next) => ENV_ASSIGNMENT.test(next))) {
          const [key, item] = assignment(word)
          env[key] = item
        }
        break
      case '-H':
      case '--header':
        for (const word of values((next) => HEADER_LINE.test(next) && !URL_LIKE.test(next))) {
          const [key, item] = header(word)
          headers[key] = item
        }
        break
      default:
        throw new McpAddCommandError(isOAuthClientFlag(flag) ? 'unsupported' : 'invalid')
    }
  }
  const [name, target, ...args] = positional
  if (target === undefined) {
    throw new McpAddCommandError('invalid')
  }
  const remote = transport === undefined ? URL_LIKE.test(target) : transport !== 'stdio'
  if (remote) {
    if (args.length > 0 || Object.keys(env).length > 0) {
      throw new McpAddCommandError('invalid')
    }
    return entry(name, {
      type: transport ?? 'http',
      url: target,
      ...(Object.keys(headers).length > 0 ? { headers } : {})
    })
  }
  if (Object.keys(headers).length > 0) {
    throw new McpAddCommandError('invalid')
  }
  return entry(name, {
    type: 'stdio',
    command: target,
    args,
    ...(Object.keys(env).length > 0 ? { env } : {})
  })
}

function parseClaudeAddJson(tokens: readonly string[]): AgentMcpConfigEntry {
  const positional: string[] = []
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!
    if (token === '--') {
      positional.push(...tokens.slice(index + 1))
      break
    }
    if (!token.startsWith('-')) {
      positional.push(token)
      continue
    }
    const [flag, inline] = splitLongFlag(token)
    switch (flag) {
      case '-s':
      case '--scope':
        requiredValue(tokens, index, inline)
        if (inline === undefined) {
          index += 1
        }
        break
      default:
        throw new McpAddCommandError(isOAuthClientFlag(flag) ? 'unsupported' : 'invalid')
    }
  }
  const [name, json, ...rest] = positional
  const errors: ParseError[] = []
  const raw: unknown = json === undefined ? undefined : parseJsonc(json, errors)
  if (
    rest.length > 0 ||
    errors.length > 0 ||
    typeof raw !== 'object' ||
    raw === null ||
    Array.isArray(raw)
  ) {
    throw new McpAddCommandError('invalid')
  }
  return entry(name, Object.fromEntries(Object.entries(raw)))
}

// Codex: `codex mcp add <name> [--env K=V]... (--url <url> | [--] <command> [args]...)`.
function parseCodexAdd(tokens: readonly string[]): AgentMcpConfigEntry {
  let name: string | undefined
  let url: string | undefined
  const env: Record<string, string> = {}
  const stdio = (start: number): AgentMcpConfigEntry => {
    const [command, ...args] = tokens.slice(start)
    if (url !== undefined || command === undefined) {
      throw new McpAddCommandError('invalid')
    }
    return entry(name, {
      command,
      args,
      ...(Object.keys(env).length > 0 ? { env } : {})
    })
  }
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!
    if (token === '--') {
      return stdio(index + 1)
    }
    const [flag, inline] = splitLongFlag(token)
    const value = (): string => {
      const next = requiredValue(tokens, index, inline)
      if (inline === undefined) {
        index += 1
      }
      return next
    }
    if (flag === '--env') {
      const [key, item] = assignment(value())
      env[key] = item
    } else if (flag === '--url') {
      url = value()
    } else if (flag === '--bearer-token-env-var') {
      // The token comes from Codex's own environment, which Orca can't carry.
      throw new McpAddCommandError('unsupported')
    } else if (token.startsWith('-')) {
      throw new McpAddCommandError('invalid')
    } else if (name === undefined) {
      name = token
    } else if (URL_LIKE.test(token)) {
      // A forgotten --url, not a command.
      throw new McpAddCommandError('invalid')
    } else {
      return stdio(index)
    }
  }
  if (url === undefined || Object.keys(env).length > 0) {
    throw new McpAddCommandError('invalid')
  }
  return entry(name, { type: 'http', url })
}

/** The server one `mcp add` line saves; `tokens` are the whole line's shell words. */
export function parseMcpAddCommand(tokens: readonly string[]): AgentMcpConfigEntry {
  const kind = mcpAddCommandKind(tokens)
  const rest = tokens.slice(3)
  switch (kind) {
    case 'claude':
      return parseClaudeAdd(rest)
    case 'claude-json':
      return parseClaudeAddJson(rest)
    case 'codex':
      return parseCodexAdd(rest)
    case null:
      throw new McpAddCommandError('invalid')
  }
}
