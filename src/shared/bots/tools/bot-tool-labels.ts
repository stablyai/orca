import type { BotOwnTool } from '../../bot-tools'

/** notion → Notion, globex-metrics → Globex metrics. */
export function botToolTitle(name: string): string {
  const words = name.replace(/[-_]+/g, ' ').trim()
  return words ? `${words[0]!.toUpperCase()}${words.slice(1)}` : name
}

/** A listed app's name for the tool added under it; one the user named keeps that name. */
export function botToolAppTitle({
  tool,
  app
}: {
  tool: { name: string }
  app: { id: string; name: string } | null
}): string {
  return app?.id === tool.name ? app.name : botToolTitle(tool.name)
}

/** What tells a URL server from a command; a sign-in in any shape, as the phone's carries only its state. */
type ToolKind = Pick<BotOwnTool, 'detail' | 'remote'> & { signIn?: object }

/**
 * A URL server: one with saved values or Orca's own sign-in isn't `remote`, but still has an address,
 * or on a shared bot, whose host withholds the address, a sign-in.
 */
export function isBotUrlTool(tool: ToolKind): boolean {
  return tool.remote || tool.signIn !== undefined || /^https?:\/\//i.test(tool.detail)
}

/** A row's short line: a remote server's host, or the package or program a command runs. */
export function botToolSubtitle(tool: ToolKind): string {
  if (isBotUrlTool(tool)) {
    try {
      return new URL(tool.detail).host
    } catch {
      return tool.detail
    }
  }
  const [program = '', ...args] = tool.detail.split(/\s+/)
  const runs = args.find((arg) => !arg.startsWith('-')) ?? program
  const base = runs.split(/[\\/]/).filter(Boolean)
  // A script names its folder: node ~/tools/metrics-mcp/index.js → metrics-mcp.
  const last = base.at(-1) ?? runs
  return /^index\.[cm]?[jt]s$/.test(last) && base.length > 1
    ? base.at(-2)!
    : last.replace(/@[^@/]*$/, '')
}

/** The platform's words for botToolsLine. */
export type BotToolsLineWords = {
  none: string
  /** "{{count}} from {{agent}}": the bot has only its owner's own tools. */
  from: (count: number) => string
  /** "{{count}} more from {{agent}}", after the bot's own tools. */
  more: (count: number) => string
  list: (names: readonly string[]) => string
}

/** "Sentry, Playwright · 6 more from Claude Code"; null until the tools are read. */
export function botToolsLine(
  tools: { own: readonly Pick<BotOwnTool, 'name'>[]; inherited: readonly unknown[] } | null,
  words: BotToolsLineWords
): string | null {
  if (!tools) {
    return null
  }
  const own = tools.own.map((tool) => botToolTitle(tool.name))
  const inherited = tools.inherited.length
  if (own.length === 0) {
    return inherited > 0 ? words.from(inherited) : words.none
  }
  const names = words.list(own)
  return inherited > 0 ? `${names} · ${words.more(inherited)}` : names
}
