import { asPlainRecord } from '../../../validation/plain-record'
import type { NativeChatTextBlock } from '../../native-chat-types'

export const MCP_SERVERS_PRESENTATION = 'mcp-servers'
export const MCP_SERVERS_FRAME_KIND = 'mcp-servers'

/** How many of a chat's MCP servers work, need a sign-in, or failed to start. */
export type McpServerCounts = { connected: number; needsAuth: number; failed: number }

/** claude.ai connectors never count: Claude lists ones nobody ever connected as needing a sign-in. */
export function isOwnMcpServer(server: { name: string; source?: string | null }): boolean {
  return server.source !== 'claudeai' && !server.name.startsWith('claude.ai ')
}

/** Servers the person switched off never count. */
export function countMcpServers(servers: readonly { status: string }[]): McpServerCounts {
  const count = (status: string): number =>
    servers.filter((server) => server.status === status).length
  return {
    connected: count('connected'),
    needsAuth: count('needs-auth'),
    failed: count('failed')
  }
}

export function mcpServersBroken({ needsAuth, failed }: McpServerCounts): boolean {
  return needsAuth + failed > 0
}

/** The row's words for a client that does not know it. */
export function mcpServersText(counts: McpServerCounts): string {
  const { connected, needsAuth, failed } = counts
  const parts = mcpServersBroken(counts)
    ? [
        needsAuth > 0 ? `${needsAuth} need${needsAuth === 1 ? 's' : ''} sign-in` : '',
        failed > 0 ? `${failed} failed` : ''
      ]
    : [`${connected} connected`]
  return ['MCP servers', ...parts.filter(Boolean)].join(' · ')
}

export function readMcpServersBlock(block: NativeChatTextBlock): McpServerCounts | null {
  try {
    const counts = asPlainRecord(JSON.parse(block.providerFrame?.payload.head ?? 'null'))
    const read = (key: string): number => {
      const value = counts?.[key]
      return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0
    }
    return counts
      ? { connected: read('connected'), needsAuth: read('needsAuth'), failed: read('failed') }
      : null
  } catch {
    return null
  }
}
