// Apart from bot-mcp-apps.ts, which the weekly app check loads in plain Node and so imports nothing.
import { botToolUrlOrigin, type BotOwnTool } from '../../bot-tools'
import { isBotUrlTool } from '../tools/bot-tool-labels'
import { BOT_MCP_APPS, botMcpAppUrl, parseWebUrl, type BotMcpApp } from './bot-mcp-apps'

/** One of the app's own sites, whatever the path, so an older or scoped address still counts. */
function isAtAppSite({ url, variable }: BotMcpApp, saved: string): boolean {
  if (variable && !('choices' in variable)) {
    return false
  }
  const sites = variable ? variable.choices.map((choice) => choice.value) : [undefined]
  // React Native's URL.origin keeps capitals and the default port.
  const origin = botToolUrlOrigin(saved)
  return sites.some((site) => botToolUrlOrigin(botMcpAppUrl({ url, variable }, site)) === origin)
}

/** An app at a host the user types is known by its path. */
function isAtTypedHost(app: BotMcpApp, saved: URL): boolean {
  return (
    app.variable !== undefined &&
    !('choices' in app.variable) &&
    saved.pathname.replace(/\/$/, '').endsWith(new URL(botMcpAppUrl(app)).pathname)
  )
}

/** The listed app a saved address belongs to. */
function botMcpAppAt(url: string): BotMcpApp | null {
  const saved = parseWebUrl(url)
  if (!saved) {
    return null
  }
  // A vendor's own host settles it before a path any host could have.
  return (
    BOT_MCP_APPS.find((app) => isAtAppSite(app, url)) ??
    BOT_MCP_APPS.find((app) => isAtTypedHost(app, saved)) ??
    null
  )
}

/** The listed app a tool is, by its saved address; its name on the bot proves nothing. */
export function botMcpAppOf(
  tool: Pick<BotOwnTool, 'name' | 'detail' | 'remote'> & { signIn?: object }
): BotMcpApp | null {
  // A saved address is never empty: a shared bot's host withheld it, so only the name is left.
  return tool.detail === '' && isBotUrlTool(tool)
    ? (BOT_MCP_APPS.find((app) => app.id === tool.name) ?? null)
    : botMcpAppAt(tool.detail)
}
