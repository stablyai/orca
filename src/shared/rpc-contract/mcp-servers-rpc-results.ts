import type { TuiAgent } from '../agent-launch/catalog/tui-agent'
import type { BotToolSignInAttemptView } from '../bot-tool-sign-in'
import type { BotToolDetails, BotToolProblem } from '../bot-tools'
import type {
  DiscoveredMcpServer,
  McpAgentFiles,
  McpHostList,
  McpServer,
  McpServerConnection
} from '../mcp-servers/mcp-servers'

export type StaleMcpTerminalPane = {
  worktreeId: string
  tabId: string
  leafId: string
  agent: TuiAgent | null
  busy: boolean | null
}

export type McpServerRpcResults = {
  'mcpServers.add': { server: McpServer; servers: McpServer[] }
  'mcpServers.agentFiles.allow': { agentFiles: McpAgentFiles }
  'mcpServers.connect': McpServerConnection
  'mcpServers.copy': { server: McpServer }
  'mcpServers.details': BotToolDetails & { id: string }
  'mcpServers.discover': { servers: DiscoveredMcpServer[] }
  'mcpServers.list': McpHostList
  'mcpServers.move': { server: McpServer }
  'mcpServers.problems': { problems: Record<string, BotToolProblem> }
  'mcpServers.remove': { removed: string }
  'mcpServers.sessions.restart': { restarted: number; skipped: number }
  /** Older hosts may omit busy counts or pane addresses. */
  'mcpServers.sessions.stale': {
    count: number
    restartable: number
    busy?: number
    panes?: StaleMcpTerminalPane[]
  }
  'mcpServers.setAgentEnabled': { server: McpServer }
  'mcpServers.setSharedProcess': { server: McpServer }
  'mcpServers.setWorkspaces': { server: McpServer }
  'mcpServers.signIn.cancel': BotToolSignInAttemptView
  'mcpServers.signIn.finish': BotToolSignInAttemptView
  'mcpServers.signIn.start': BotToolSignInAttemptView
  'mcpServers.signIn.wait': BotToolSignInAttemptView
  'mcpServers.signOut': { server: McpServer }
  'mcpServers.update': { server: McpServer }
}
