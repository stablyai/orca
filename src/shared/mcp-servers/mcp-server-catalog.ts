// The servers "Add an MCP server" lists on desktop and phone: the vendors' MCP apps bots use, plus
// the two that bots reach through Orca's own connectors instead (GitHub, Linear).
import { freeBotToolName } from '../bot-tools'
import { BOT_MCP_APPS, matchesAppEndpoint, type BotMcpApp } from '../bots/connectors/bot-mcp-apps'
import { botToolTitle } from '../bots/tools/bot-tool-labels'

export type McpServerCatalogCategory = 'coding' | 'chat' | 'monitoring' | 'docs' | 'more'

export const MCP_SERVER_CATALOG_CATEGORIES: readonly McpServerCatalogCategory[] = [
  'coding',
  'chat',
  'monitoring',
  'docs',
  'more'
]

/** With `headers`, the server takes a token: Add opens Custom server prefilled instead of adding it. */
export type McpServerCatalogEntry = Omit<BotMcpApp, 'category' | 'composio'> & {
  category: McpServerCatalogCategory
  headers?: readonly { key: string; value: string }[]
}

const GITHUB: McpServerCatalogEntry = {
  id: 'github',
  name: 'GitHub',
  line: 'Issues, pull requests and code search',
  url: 'https://api.githubcopilot.com/mcp/',
  signIn: 'none',
  headers: [{ key: 'Authorization', value: 'Bearer ' }],
  category: 'coding'
}

const LINEAR: McpServerCatalogEntry = {
  id: 'linear',
  name: 'Linear',
  line: 'Read and update issues and projects',
  url: 'https://mcp.linear.app/mcp',
  signIn: 'browser',
  category: 'docs'
}

// The bots' finer categories past the four named here (mail, sales, design) read as More.
const categoryOf = (category: BotMcpApp['category']): McpServerCatalogCategory =>
  MCP_SERVER_CATALOG_CATEGORIES.find((named) => named === category) ?? 'more'

function catalogEntry({ category, composio: _composio, ...app }: BotMcpApp): McpServerCatalogEntry {
  return { ...app, category: categoryOf(category) }
}

export const MCP_SERVER_CATALOG: readonly McpServerCatalogEntry[] = [
  GITHUB,
  ...BOT_MCP_APPS.map(catalogEntry).flatMap((entry) =>
    entry.id === 'atlassian' ? [LINEAR, entry] : [entry]
  )
]

type SavedServer = { name: string; detail: string; transport?: 'http' | 'command' }

export function serverMatchesEndpoint(entry: McpServerCatalogEntry, server: SavedServer): boolean {
  return server.transport === 'http' && matchesAppEndpoint(entry, server.detail)
}

/** An endpoint-bound preset may have been added under a free name such as atomicmail-2. */
export function catalogEntryForServer(server: SavedServer): McpServerCatalogEntry | undefined {
  return (
    MCP_SERVER_CATALOG.find((entry) => !entry.matchByEndpoint && entry.id === server.name) ??
    MCP_SERVER_CATALOG.find(
      (entry) => entry.matchByEndpoint && serverMatchesEndpoint(entry, server)
    )
  )
}

/** Show the saved name on rows and removal prompts when several accounts share a URL. */
export function catalogServerTitle(name: string, entry: McpServerCatalogEntry | undefined): string {
  if (!entry) {
    return botToolTitle(name)
  }
  return entry.matchByEndpoint && name !== entry.id ? `${entry.name} (${name})` : entry.name
}

export function catalogInstallName(
  entry: Pick<BotMcpApp, 'id' | 'matchByEndpoint'>,
  saved: readonly { name: string }[]
): string {
  return entry.matchByEndpoint
    ? freeBotToolName(entry.id, new Set(saved.map((item) => item.name)))
    : entry.id
}
