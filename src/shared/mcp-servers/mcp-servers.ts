// The MCP servers a host gives its agents' sessions: one list per host, kept beside bot tools in the
// same file format, with which agents and workspaces each server is on for.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import type { BotToolSignInStatus } from '../bot-tool-sign-in'
import { isFloatingWorkspaceId } from '../workspace/identity/floating-workspace-worktree'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '../worktree/id'

export { MCP_SERVERS_RUNTIME_CAPABILITY } from './mcp-servers-capability'

/** An agent's id as the host names it (claude, codex…); loose, so a newer client's agents pass. */
export const MCP_SERVER_AGENT_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/

/**
 * A repo id, or `folder:<id>` for a folder workspace: never a worktree id (`<repo>::<path>`), so a
 * choice holds for every worktree of the repo.
 */
export const McpServerWorkspaceKey = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(512)
    .refine(
      (key) => !key.includes('::') && !key.startsWith('worktree:'),
      'Name a repo or folder workspace, not a worktree'
    )
)

/**
 * Where a server is on: a workspace in `on` has it, one in `off` doesn't, and any other (one added
 * later) follows `later`. "All workspaces" is `{ later: true, on: [], off: [] }`.
 */
export const McpServerWorkspacesSchema = lazyZodSchema(() =>
  z
    .strictObject({
      later: z.boolean(),
      on: z.array(McpServerWorkspaceKey).max(1000),
      off: z.array(McpServerWorkspaceKey).max(1000)
    })
    .refine(({ on, off }) => {
      // Every launch parses each server's choice, and the usual one has an empty side.
      if (on.length === 0 || off.length === 0) {
        return true
      }
      const offKeys = new Set(off)
      return !on.some((key) => offKeys.has(key))
    }, 'A workspace is either on or off')
)
export type McpServerWorkspaces = z.infer<typeof McpServerWorkspacesSchema>

export const ALL_MCP_SERVER_WORKSPACES: McpServerWorkspaces = { later: true, on: [], off: [] }

/** The agents Orca delivers MCP servers to, in the order Settings lists them. */
export const MCP_SERVER_AGENTS = [
  'claude',
  'codex',
  'opencode',
  'copilot',
  'pi',
  'amp',
  'grok',
  'cursor',
  'droid',
  'antigravity'
] as const
export type McpServerAgent = (typeof MCP_SERVER_AGENTS)[number]

/** Maps versioned agent ids to the canonical agent id stored in `agentsOff`. */
export function normalizeMcpAgentId(agent: string): string {
  return agent === 'opencode2' ? 'opencode' : agent
}

/** The agents whose terminal CLI reads only its own MCP file, so Orca keeps its servers there. */
export const MCP_FILE_AGENTS = ['grok', 'cursor', 'droid', 'antigravity'] as const
export type McpFileAgent = (typeof MCP_FILE_AGENTS)[number]
/** Per agent, whether the user let Orca keep its servers in that agent's file. */
export type McpAgentFiles = Record<McpFileAgent, boolean>

/** Every file agent's answer from `allowed`. */
export function mcpAgentFilesFrom(allowed: (agent: McpFileAgent) => boolean): McpAgentFiles {
  return {
    grok: allowed('grok'),
    cursor: allowed('cursor'),
    droid: allowed('droid'),
    antigravity: allowed('antigravity')
  }
}

/** Whether `agent`'s terminal CLI reads servers only from its own MCP file. */
export function isMcpFileAgent(agent: string): agent is McpFileAgent {
  return MCP_FILE_AGENTS.some((entry) => entry === agent)
}

/**
 * Whether a server is on for `agent`: not listed in `agentsOff`, and for a file-based agent
 * (`MCP_FILE_AGENTS`) also allowed to edit that agent's own MCP file.
 */
export function isMcpServerAgentOn(
  agentsOff: readonly string[],
  agent: string,
  agentFiles: Readonly<Partial<McpAgentFiles>>
): boolean {
  const normalized = normalizeMcpAgentId(agent)
  if (agentsOff.includes(normalized) || agentsOff.includes(agent)) {
    return false
  }
  return !isMcpFileAgent(normalized) || agentFiles[normalized] === true
}

/** Why no server from Orca reaches an agent's sessions, whichever server it is. */
export type McpAgentProblem = {
  /** `blocked`: the agent's own (organization) settings refuse them; `terminal-off`: its terminal
   *  sessions can't take them. */
  kind: 'blocked' | 'terminal-off'
  detail: string
}

/** What mcpServers.list answers. */
export type McpHostList = {
  servers: McpServer[]
  agentFiles: McpAgentFiles
  /** By agent id; an agent with no problem is absent. */
  agentProblems?: Record<string, McpAgentProblem>
  /** Home folder keys (`folder:<id>`) of bots whose host MCP servers are controlled by a bound project repo. */
  projectBoundBotHomeKeys?: string[]
}

/** One server in a host's list, as a client shows it. */
export type McpServer = {
  /** Stable across renames. */
  id: string
  name: string
  /** The URL, or the command line that starts it. */
  detail: string
  transport: 'http' | 'command'
  /** An HTTP server whose agents' own CLIs sign in to it: no saved headers and no Orca sign-in. */
  remote: boolean
  /** Present only on a server Orca signs in to itself. */
  signIn?: BotToolSignInStatus
  /**
   * Its saved key is missing or doesn't open on this computer, and its server offers no sign-in.
   * One that doesn't open also has `signIn` lost and unreadable, for clients that predate this:
   * read this first.
   */
  keyMissing?: true
  /** Agents it's off for; on for every other agent. */
  agentsOff: string[]
  workspaces: McpServerWorkspaces
  /** A command server Orca runs once for every agent instead of once per session. */
  sharedProcess: boolean
  /** Present on a server a plugin adds: its settings are the plugin's, and it goes with the plugin. */
  plugin?: { key: string; name: string }
}

/**
 * What `orca mcp connect` bridges an agent's stdio to: nothing (off for that agent, workspace or
 * caller), an HTTP address with the headers to send (Orca's relay and its token when Orca holds the
 * sign-in), or the command that starts it. It carries a token and secret env, so it's never logged.
 */
export type McpServerConnection =
  | { on: false }
  | { on: true; url: string; headers: Record<string, string> }
  | { on: true; command: string; args: string[]; env: Record<string, string> }

/** A server set up in an agent's own config or a repo's files, merged across agents by URL or command. */
export type DiscoveredMcpServer = {
  /** Opaque; names this entry to mcpServers.move and mcpServers.copy. */
  key: string
  name: string
  detail: string
  transport: 'http' | 'command'
  agents: string[]
  /**
   * The agents Move takes it out of: those whose sessions on the host get Orca's list. The others
   * keep their copy. Absent from older hosts, which take it out of every agent.
   */
  removesFrom?: string[]
  /** The absolute config paths it came from. */
  files: string[]
  /** Empty for a user-level server; for a local-scope one, the repos or folders it's limited to. */
  projectNames: string[]
  /** False for a repo's own files (shared with the team): listed, never moved. */
  movable: boolean
}

/** The agents Move takes a discovered server out of. */
export function mcpMoveRemovesFrom(server: {
  agents: readonly string[]
  removesFrom?: readonly string[] | undefined
}): readonly string[] {
  return server.removesFrom ?? server.agents
}

export const MCP_SERVER_TYPED_FAILURE_CODES = [
  'mcp_server_gone',
  'mcp_server_name_taken',
  'mcp_server_no_sign_in',
  'mcp_server_stale',
  'mcp_server_not_command',
  'mcp_server_from_plugin',
  'mcp_server_not_for_caller',
  'mcp_servers_off',
  'mcp_servers_not_yet'
] as const

export type McpServerTypedFailureCode = (typeof MCP_SERVER_TYPED_FAILURE_CODES)[number]

export function isMcpServerTypedFailureCode(code: string): code is McpServerTypedFailureCode {
  return MCP_SERVER_TYPED_FAILURE_CODES.some((entry) => entry === code)
}

/**
 * The key a session's workspace has in a server's Workspaces: the repo of its worktree, or the
 * folder workspace itself; null for a chat in no workspace (the floating one).
 */
export function mcpServerWorkspaceKeyOf(workspaceId: string): string | null {
  const id = normalizeWorkspaceSessionKeyToWorkspaceId(workspaceId)
  if (isFloatingWorkspaceId(id)) {
    return null
  }
  return id.startsWith('folder:') ? id : getRepoIdFromWorktreeId(id)
}

/** Whether a server is on in the workspace with this key; one named nowhere follows `later`. */
export function isMcpServerOnInWorkspace(
  workspaces: McpServerWorkspaces,
  key: string | null
): boolean {
  if (key !== null && workspaces.on.includes(key)) {
    return true
  }
  if (key !== null && workspaces.off.includes(key)) {
    return false
  }
  return workspaces.later
}

/**
 * `next` applied onto `stored` as the edit it was from `base`: only the workspaces (and `later`)
 * the editor changed take `next`'s value; every other one keeps what `stored` says, so another
 * client's save since `base` survives.
 */
export function mergeMcpServerWorkspaces(
  stored: McpServerWorkspaces,
  base: McpServerWorkspaces,
  next: McpServerWorkspaces
): McpServerWorkspaces {
  const later = base.later === next.later ? stored.later : next.later
  // Sets, not the lists' includes: up to 1000 keys a list, each looked up three times.
  const lookup = ({ later: byDefault, on, off }: McpServerWorkspaces) => {
    const onSet = new Set(on)
    const offSet = new Set(off)
    return (key: string): boolean => onSet.has(key) || (byDefault && !offSet.has(key))
  }
  const [inStored, inBase, inNext] = [lookup(stored), lookup(base), lookup(next)]
  const keys = new Set([stored, base, next].flatMap((value) => [...value.on, ...value.off]))
  const isOn = (key: string): boolean => (inBase(key) === inNext(key) ? inStored(key) : inNext(key))
  return later
    ? { later, on: [], off: [...keys].filter((key) => !isOn(key)) }
    : { later, on: [...keys].filter(isOn), off: [] }
}
