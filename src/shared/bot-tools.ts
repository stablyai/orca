// A bot's tools (MCP servers): its own, kept in its home folder through its agent's own per-folder
// mechanism, beside the ones it inherits from its owner's Claude Code or Codex.
import * as z from 'zod'
import type { BotToolSignInStatus } from './bot-tool-sign-in'
import type { BotAgent } from './bot-types'
import { botToolLauncher, botToolLaunchTarget } from './bots/tools/bot-tool-launch-target'
import { withoutPastedWindowsPathWrapping } from './file-access/typed-wsl-host-path'
import type { ToolInputHostCopyCode } from './host-copy/tool-input-host-copy'
import { englishTranslate, type CopyTranslate } from './i18n/english-translate'
import { lazyZodSchema } from './schema/lazy-zod-schema'

/** Only on the owner's own copy: the bot's host refuses a teammate a tool's saved settings and the
 *  owner's MCP servers. */
export const maySetUpBotTools = (bot: { shareViewer?: object }): boolean => !bot.shareViewer

export const BOT_TOOL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const BotToolName = lazyZodSchema(() => z.string().regex(BOT_TOOL_NAME_PATTERN))

/** Upper bound for an inlined MCP server icon data URI (64 KiB raw image base64-encoded). */
export const MAX_BOT_TOOL_SERVER_ICON_LENGTH = 128 * 1024
const BOT_TOOL_SERVER_ICON_RASTER_PATTERN =
  /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/
const BOT_TOOL_SERVER_ICON_SVG_PATTERN = /^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+={0,2}$/

/** Host-validated raster data URI (`png`, `jpeg`, `gif`, `webp`); safe in desktop and React Native `<Image>`. */
export function isSafeBotToolRasterServerIcon(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_BOT_TOOL_SERVER_ICON_LENGTH &&
    BOT_TOOL_SERVER_ICON_RASTER_PATTERN.test(value)
  )
}

/** Host-validated inline image data URI captured from an MCP server's `initialize` metadata. */
export function isSafeBotToolServerIcon(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_BOT_TOOL_SERVER_ICON_LENGTH &&
    (BOT_TOOL_SERVER_ICON_RASTER_PATTERN.test(value) ||
      BOT_TOOL_SERVER_ICON_SVG_PATTERN.test(value))
  )
}

/** One of the bot's own servers, as its agent's config holds it. */
export const BOT_TOOL_HEADER_NAME_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
export const BOT_TOOL_ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/
const Text = lazyZodSchema(() =>
  z
    .string()
    .max(4096)
    .refine((value) => !value.includes('\0'))
)
// React Native's URL reads username, password and origin with regexes over the whole text, so an `@`
// in a path (https://server.smithery.ai/@owner/mcp) reads as a user there; read the authority instead.
function botToolUrlAuthority(value: string): { userinfo: string; hostPort: string } | null {
  const authority = /^https?:\/\/[/\\]*([^/?#\\]*)/i.exec(value)?.[1]
  if (authority === undefined) {
    return null
  }
  const at = authority.lastIndexOf('@')
  return { userinfo: at === -1 ? '' : authority.slice(0, at), hostPort: authority.slice(at + 1) }
}
/** A valid tool URL's origin, as `new URL().origin` gives it in Node and browsers. */
export function botToolUrlOrigin(value: string): string {
  const scheme = /^https?:/i.exec(value)?.[0].toLowerCase() ?? ''
  const hostPort = (botToolUrlAuthority(value)?.hostPort ?? '').toLowerCase()
  try {
    // Normalize only the authority: a path `@` (server/@owner/mcp) stays out of the URL parser.
    return new URL(`${scheme}//${hostPort}`).origin
  } catch {
    return `${scheme}//${hostPort.replace(scheme === 'https:' ? /:443$/ : /:80$/, '')}`
  }
}
export const BotToolUrl = lazyZodSchema(() =>
  z
    .string()
    .max(2048)
    .refine((value) => {
      try {
        new URL(value)
        // The authority read only matches http(s)://, so it settles the scheme too. An empty user and
        // password (`https://@host`, `https://:@host`) is no credential.
        const authority = botToolUrlAuthority(value)
        return authority !== null && (authority.userinfo === '' || authority.userinfo === ':')
      } catch {
        return false
      }
    }, 'Use an HTTP or HTTPS URL without embedded credentials')
)
// Spawned without a shell, so pasted "Copy as path" quotes would be part of the file name.
const Executable = lazyZodSchema(() =>
  Text.pipe(z.string().min(1).max(1024))
    .refine((value) => value.trim() === value && !/[\r\n]/.test(value), 'Enter one executable path')
    .transform((value) => withoutPastedWindowsPathWrapping(value).trim())
)
export const BotToolServerSchema = lazyZodSchema(() =>
  z.union([
    z.object({
      name: BotToolName,
      url: BotToolUrl,
      transport: z.literal('http').optional(),
      headers: z
        .record(
          z.string().regex(BOT_TOOL_HEADER_NAME_PATTERN),
          Text.refine((value) => !/[\r\n]/.test(value))
        )
        .optional(),
      /** Its headers, kept by the host outside the bot's folder; the agent reaches it through Orca's relay. */
      credential: z
        .string()
        .regex(/^[A-Za-z0-9_-]{8,64}$/)
        .optional()
    }),
    z.object({
      name: BotToolName,
      command: Executable,
      args: z.array(Text).max(64),
      env: z.record(z.string().regex(BOT_TOOL_ENV_NAME_PATTERN), Text).optional()
    })
  ])
)
export type BotToolServer = z.infer<typeof BotToolServerSchema>

const SecretRow = lazyZodSchema(() =>
  z
    .strictObject({
      key: z.string().min(1).max(256),
      value: Text.optional(),
      keep: z.literal(true).optional()
    })
    .refine(
      (row) => (row.keep === true) !== (row.value !== undefined),
      'Enter a value or keep a saved value'
    )
)
const Secrets = lazyZodSchema(() => z.array(SecretRow).max(64))
export const BotToolInputSchema = lazyZodSchema(() =>
  z.union([
    z.strictObject({
      name: BotToolName,
      url: BotToolUrl,
      transport: z.literal('http'),
      headers: Secrets
    }),
    z.strictObject({
      name: BotToolName,
      command: Executable,
      args: z.array(Text).max(64),
      env: Secrets
    })
  ])
)
export type BotToolInput = z.infer<typeof BotToolInputSchema>
/** Why the editor can't save `input`, as a code each reader words. */
export function botToolInputError(
  input: BotToolInput,
  platform: NodeJS.Platform
): ToolInputHostCopyCode | null {
  if (!BotToolInputSchema.safeParse(input).success) {
    return 'toolInputInvalid'
  }
  const remote = 'url' in input
  const rows = remote ? input.headers : input.env
  const names = rows.map((row) =>
    remote || platform === 'win32' ? row.key.toLowerCase() : row.key
  )
  if (new Set(names).size !== rows.length) {
    return 'toolInputNamesRepeat'
  }
  if (
    rows.some(
      (row) =>
        !(remote ? BOT_TOOL_HEADER_NAME_PATTERN : BOT_TOOL_ENV_NAME_PATTERN).test(row.key) ||
        (!row.keep && !row.value) ||
        (remote && /[\r\n]/.test(row.value ?? ''))
    )
  ) {
    return 'toolInputRowInvalid'
  }
  return null
}

export type BotToolSecretInput = z.infer<typeof SecretRow>
export type BotToolMaskedSecret = { key: string; configured: boolean }
export type BotToolDetails = {
  version: string
  server: { name: string } & (
    | { url: string; transport: 'http'; headers: BotToolMaskedSecret[] }
    | { command: string; args: string[]; env: BotToolMaskedSecret[] }
  )
}
export type BotToolContext = {
  folder: string
  platform: NodeJS.Platform
  agent: BotAgent
}

/** What a row says is wrong; a working tool shows nothing. */
export type BotToolProblem = {
  kind: 'sign-in' | 'failed' | 'unconfirmed'
  detail?: string
  /** A cause each client words itself; `detail` keeps the host's English for the CLI and older clients. */
  reason?: 'lost-login'
}

/** Whether Orca words this problem itself; a reason from a newer host isn't, so its text is the host's. */
export function botToolProblemOwnWords(problem: BotToolProblem | undefined): boolean {
  return problem?.reason === 'lost-login'
}

/** A problem's text: Orca's own words for a cause it knows, else the host's (CLI or server output). */
export function botToolProblemText(
  problem: BotToolProblem | undefined,
  t: CopyTranslate = englishTranslate
): string | undefined {
  return botToolProblemOwnWords(problem)
    ? t('bots.tools.lostLogin', 'Saved sign-in or key is missing')
    : problem?.detail
}

/** Changes with a tool's real settings, which `detail` redacts; comparable only within one host run. */
export type BotToolRevision = { hostRun: string; digest: string }

type ListedToolSettings = Pick<ListedBotOwnTool, 'detail' | 'remote' | 'revision'>

/** Whether two listings show the same settings; an older or restarted host's compare as shown. */
export function sameBotToolSettings(a: ListedToolSettings, b: ListedToolSettings): boolean {
  const comparable = a.revision && a.revision.hostRun === b.revision?.hostRun
  return (
    a.detail === b.detail &&
    a.remote === b.remote &&
    (!comparable || a.revision?.digest === b.revision?.digest)
  )
}

export type BotOwnTool = {
  name: string
  /** The URL, or the command line that starts it with its credentials redacted. */
  detail: string
  /** Signs in in a browser through its agent's CLI (a remote server); a command never does. */
  remote: boolean
  /** Present only on a tool Orca signs in to itself, whichever agent the bot runs. */
  signIn?: BotToolSignInStatus
  /** Its saved key is missing or doesn't open on this computer, and its server offers no sign-in. */
  keyMissing?: true
  /** Host-fetched inline `data:image/...` icon from the MCP server's `initialize` `serverInfo.icons`. */
  serverIcon?: string
}

/** A tool in a list, never in a saved chat card; no `revision` from an older host. */
export type ListedBotOwnTool = BotOwnTool & { revision?: BotToolRevision }

/** A tool the bot gets from its owner's own config; read-only here. */
export type BotInheritedTool = { name: string; plugin?: true }

export type BotTools = {
  agent: BotAgent
  own: ListedBotOwnTool[]
  /** The enabled user servers in the owner's own agent config (and Claude Code's plugins). */
  inherited: BotInheritedTool[]
  /** Whether its sessions also take the host's MCP server list; absent from an older host. */
  hostMcpServers?: boolean
  /** The workspace key this host uses to scope host MCP servers for this bot; absent from older hosts. */
  hostMcpWorkspaceKey?: string
}

export const botToolDetail = (server: BotToolServer): string =>
  'url' in server ? server.url : [server.command, ...server.args].join(' ')

// Words a package or host name carries that say nothing about which tool it is.
const NAME_NOISE = new Set([
  'mcp',
  'server',
  'servers',
  'api',
  'www',
  'app',
  'com',
  'io',
  'dev',
  'ai'
])

const meaningful = (words: readonly string[]): string =>
  words
    .map((word) => word.toLowerCase().replace(/[^a-z0-9]/g, ''))
    .filter((word) => word && !NAME_NOISE.has(word))
    .join('-')
    .slice(0, 64)

// Path segments that say nothing about which tool it is.
const PATH_NOISE = new Set(['index', 'main', 'src', 'dist', 'build', 'bin', 'lib', 'out'])

/** The script's last meaningful path segment; never the user folder under Users/ or home/. */
function nameFromScriptPath(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  const home = parts.findIndex((part) => /^(users|home)$/i.test(part))
  for (let i = parts.length - 1; i >= (home === -1 ? 0 : home + 2); i -= 1) {
    const part = i === parts.length - 1 ? parts[i].replace(/\.[^.]+$/, '') : parts[i]
    const name = PATH_NOISE.has(part.toLowerCase()) ? '' : meaningful(part.split(/[-_.]/))
    if (name) {
      return name
    }
  }
  return ''
}

/** A short name from a URL's host or a command's package: mcp.notion.com → notion. */
export function botToolNameFrom(detail: string, fallback = 'tool'): string {
  let name: string
  try {
    name = meaningful(new URL(detail).hostname.split('.'))
  } catch {
    const parts = detail.trim().split(/\s+/)
    const pkg = parts.find((part, index) => index > 0 && !part.startsWith('-')) ?? parts[0] ?? ''
    if (!pkg.startsWith('@') && /[\\/]/.test(pkg)) {
      name = nameFromScriptPath(pkg)
    } else {
      // The package's own name, else its scope (@sentry/mcp-server → sentry); never its version.
      const [scope, base] = pkg.startsWith('@') ? pkg.slice(1).split('/') : [undefined, pkg]
      const words = (base ?? '').replace(/@[^@]*$/, '').split(/[-_.]/)
      name = meaningful(words) || meaningful([scope ?? ''])
    }
  }
  return BOT_TOOL_NAME_PATTERN.test(name) ? name : fallback
}

/** A short name for a start command, from its separate words so a quoted value stays whole. */
export function botToolNameFromCommand(words: readonly string[]): string {
  const launcher = botToolLauncher(words)
  if (!launcher) {
    return botToolNameFrom(words.join(' '))
  }
  if (launcher === 'cmd') {
    return botToolNameFromCommand(words.slice(2))
  }
  const target = botToolLaunchTarget(words)
  return target ? botToolNameFrom(`${launcher} ${target}`, launcher) : launcher
}

/** `name`, or the first of name-2, name-3… that nothing in `taken` uses. */
export function freeBotToolName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) {
    return name
  }
  for (let n = 2; ; n += 1) {
    const candidate = `${name.slice(0, 64 - `-${n}`.length)}-${n}`
    if (!taken.has(candidate)) {
      return candidate
    }
  }
}
