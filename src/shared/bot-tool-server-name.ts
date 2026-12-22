// Naming a URL tool from what its MCP server calls itself, not the URL's host.
import { BOT_MCP_APPS } from './bots/bot-mcp-apps'
import { BOT_TOOL_NAME_PATTERN, botToolNameFrom, meaningful } from './bot-tools'

// Names SDKs and proxies give every server: they say nothing about which tool it is.
const CATALOG_APP_IDS = new Set(BOT_MCP_APPS.map((app) => app.id))
const GENERIC_SERVER_NAMES = new Set([
  'fastmcp',
  'example',
  'default',
  'unknown',
  'unnamed',
  'test',
  'demo',
  'tool',
  'tools',
  'client',
  'proxy',
  'gateway'
])

/** A tool name from untrusted `serverInfo` (title, else name); null when it says no more than the host. */
export function botToolNameFromServerInfo(
  info: { name?: unknown; title?: unknown } | undefined,
  url: string
): string | null {
  for (const field of [info?.title, info?.name]) {
    if (typeof field !== 'string') {
      continue
    }
    // NFKD splits accents off their letters, so "Café" names "cafe" rather than "caf".
    const words = field
      .slice(0, 256)
      .normalize('NFKD')
      .split(/[^A-Za-z0-9]+/)
    const said = meaningful(words).replace(/-+$/, '')
    const host = botToolNameFrom(url)
    if (!said || GENERIC_SERVER_NAMES.has(said) || said === host) {
      continue
    }
    // A catalog app's id brings its logo and page, which an untrusted server mustn't claim.
    const name = CATALOG_APP_IDS.has(said)
      ? `${said}-${host}`.slice(0, 64).replace(/-+$/, '')
      : said
    if (BOT_TOOL_NAME_PATTERN.test(name)) {
      return name
    }
  }
  return null
}

/** Whether `name` is the one Orca makes from `url` (`botToolNameFrom`), or its `-N` dedupe. */
export function isAutoBotToolName(name: string, url: string): boolean {
  const base = botToolNameFrom(url)
  if (name === base) {
    return true
  }
  const match = /^(.+)-([1-9]\d*)$/.exec(name)
  const n = match ? Number(match[2]) : 0
  return n >= 2 && match?.[1] === base.slice(0, 64 - `-${n}`.length)
}
