// Apart from bot-mcp-apps.ts, which the weekly app check loads in plain Node and so imports nothing.
import { botToolUrlOrigin } from '../bot-tools'
import { BOT_MCP_APPS, botMcpAppUrl, parseWebUrl, type BotMcpApp } from './bot-mcp-apps'

/**
 * Whether a saved URL is the app's own server: one of its sites, whatever the path, so an older or
 * scoped address still counts. An app at a host the user types is known by its path.
 */
function isBotMcpAppUrl(app: BotMcpApp, saved: string): boolean {
  const { variable } = app
  if (variable && !('choices' in variable)) {
    const path = new URL(saved).pathname.replace(/\/$/, '')
    return path.endsWith(new URL(botMcpAppUrl(app)).pathname)
  }
  const sites = variable ? variable.choices.map((choice) => choice.value) : [undefined]
  // React Native's URL.origin keeps capitals and the default port.
  const origin = botToolUrlOrigin(saved)
  return sites.some((site) => botToolUrlOrigin(botMcpAppUrl(app, site)) === origin)
}

/** The listed app a tool's saved address belongs to; its name on the bot proves nothing. */
export function botMcpAppAt(url: string): BotMcpApp | null {
  return (parseWebUrl(url) && BOT_MCP_APPS.find((app) => isBotMcpAppUrl(app, url))) ?? null
}
