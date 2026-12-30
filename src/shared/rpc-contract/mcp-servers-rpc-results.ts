import type { BotToolSignInAttemptView } from '../bot-tool-sign-in'
import type { BotToolDetails, BotToolProblem } from '../bot-tools'
import type {
  DiscoveredMcpServer,
  McpAgentFiles,
  McpHostList,
  McpServer,
  McpServerConnection
} from '../mcp-servers/mcp-servers'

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
  /** Older hosts omit `busy`. */
  'mcpServers.sessions.stale': { count: number; restartable: number; busy?: number }
  'mcpServers.setAgentEnabled': { server: McpServer }
  'mcpServers.setSharedProcess': { server: McpServer }
  'mcpServers.setUseInAllBots': { useInAllBots: boolean }
  'mcpServers.setWorkspaces': { server: McpServer }
  'mcpServers.signIn.cancel': BotToolSignInAttemptView
  'mcpServers.signIn.finish': BotToolSignInAttemptView
  'mcpServers.signIn.start': BotToolSignInAttemptView
  'mcpServers.signIn.wait': BotToolSignInAttemptView
  'mcpServers.signOut': { server: McpServer }
  'mcpServers.update': { server: McpServer }
}
