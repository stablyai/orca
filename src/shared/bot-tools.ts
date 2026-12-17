// A bot's tools (MCP servers): its own, kept in its home folder through its agent's own per-folder
// mechanism, beside the ones it inherits from its owner's Claude Code or Codex.
import * as z from 'zod'
import type { BotToolSignInStatus } from './bot-tool-sign-in'
import type { BotAgent } from './bot-types'
import { englishTranslate, type CopyTranslate } from './i18n/english-translate'
import { lazyZodSchema } from './schema/lazy-zod-schema'

export const BOT_TOOL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const BotToolName = lazyZodSchema(() => z.string().regex(BOT_TOOL_NAME_PATTERN))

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
  return `${scheme}//${hostPort.replace(scheme === 'https:' ? /:443$/ : /:80$/, '')}`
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
const Executable = lazyZodSchema(() =>
  Text.pipe(z.string().min(1).max(1024)).refine(
    (value) => value.trim() === value && !/[\r\n]/.test(value),
    'Enter one executable path'
  )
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
/** Why the editor can't save `input`, in the reader's words (English for main and the CLI). */
export function botToolInputError(
  input: BotToolInput,
  platform: NodeJS.Platform,
  t: CopyTranslate = englishTranslate
): string | null {
  if (!BotToolInputSchema.safeParse(input).success) {
    return t('bots.tools.input.invalid', 'Enter a valid server name and URL or executable.')
  }
  const remote = 'url' in input
  const rows = remote ? input.headers : input.env
  const names = rows.map((row) =>
    remote || platform === 'win32' ? row.key.toLowerCase() : row.key
  )
  if (new Set(names).size !== rows.length) {
    return t('bots.tools.input.namesRepeat', 'Each header or environment name must be unique.')
  }
  if (
    rows.some(
      (row) =>
        !(remote ? BOT_TOOL_HEADER_NAME_PATTERN : BOT_TOOL_ENV_NAME_PATTERN).test(row.key) ||
        (!row.keep && !row.value) ||
        (remote && /[\r\n]/.test(row.value ?? ''))
    )
  ) {
    return t(
      'bots.tools.input.rowInvalid',
      'Enter a valid name and value for every row, or remove the row.'
    )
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

export type BotOwnTool = {
  name: string
  /** The URL, or the command line that starts it. */
  detail: string
  /** Signs in in a browser through its agent's CLI (a remote server); a command never does. */
  remote: boolean
  /** Present only on a tool Orca signs in to itself, whichever agent the bot runs. */
  signIn?: BotToolSignInStatus
  /** Its saved key is missing or doesn't open on this computer, and its server offers no sign-in. */
  keyMissing?: true
}

/** A tool the bot gets from its owner's own config; read-only here. */
export type BotInheritedTool = { name: string; plugin?: true }

export type BotTools = {
  agent: BotAgent
  own: BotOwnTool[]
  /** Read from Claude Code's or Codex's config; another agent's own config isn't read, so none. */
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

// A script's extension, and file or folder names that say nothing about which tool it is.
const SCRIPT_EXTENSION = /\.(?:[cm]?[jt]s|py|pyz|rb|php|sh|jar|exe|cmd|bat)$/i
const GENERIC_WORDS = [
  'index',
  'main',
  'cli',
  'client',
  'server',
  'app',
  'run',
  'start',
  'tool',
  'tools'
]
const GENERIC_WORD = new Set(GENERIC_WORDS)
const GENERIC_PATH_PART = new Set([
  ...GENERIC_WORDS,
  'mcp',
  'dist',
  'build',
  'out',
  'src',
  'bin',
  '.bin',
  'lib',
  'esm',
  'cjs',
  'umd',
  'node_modules'
])
const LOCAL_PATH_START = /^(?:\.{0,2}[\\/]|~[\\/]|[A-Za-z]:[\\/])/
const DRIVE_OR_VERSION = /^(?:[A-Za-z]:|v?\d+(?:\.\d+)*(?:-[\w.]+)?)$/i
const DIRECTORY_FLAGS = new Set(['--directory', '--cwd'])

// Why: a local script path (`node /Users/me/weather/build/index.js`) would otherwise squash every
// folder into one name; take the script's own name, else the nearest folder that says more.
// Returns '' when no part says more, so the caller keeps the old reading.
function nameFromLocalPath(path: string): string {
  const segments = path.split(/[\\/]/).filter(Boolean).toReversed()
  for (const [index, segment] of segments.entries()) {
    const part = index === 0 ? segment.replace(SCRIPT_EXTENSION, '') : segment
    if (
      GENERIC_PATH_PART.has(part.toLowerCase()) ||
      DRIVE_OR_VERSION.test(part) ||
      part.startsWith('@')
    ) {
      continue
    }
    const name = meaningful(
      part.split(/[-_.]/).filter((word) => index > 0 || !GENERIC_WORD.has(word.toLowerCase()))
    )
    if (name) {
      return name
    }
  }
  return ''
}

// Why: only a script file, the command itself or a `--directory` value is surely the server's own
// path; any other argument (a config file, a URL) says nothing about its name.
function isServerPath(parts: readonly string[], index: number): boolean {
  const part = parts[index] ?? ''
  const next = parts[index + 1] ?? ''
  // Why: the detail is joined on spaces, so `C:\\Program Files\\…` arrives cut; keep the old reading then.
  const cutAtSpace = /[\\/]/.test(next) && !next.startsWith('-') && !LOCAL_PATH_START.test(next)
  return (
    LOCAL_PATH_START.test(part) &&
    !cutAtSpace &&
    (index === 0 || SCRIPT_EXTENSION.test(part) || DIRECTORY_FLAGS.has(parts[index - 1] ?? ''))
  )
}

/** A short name from a URL's host or a command's package: mcp.notion.com → notion. */
export function botToolNameFrom(detail: string): string {
  let name: string
  try {
    name = meaningful(new URL(detail).hostname.split('.'))
  } catch {
    const parts = detail.trim().split(/\s+/)
    const pkgIndex = parts.findIndex((part, index) => index > 0 && !part.startsWith('-'))
    const pkg = parts[pkgIndex] ?? parts[0] ?? ''
    // The package's own name, else its scope (@sentry/mcp-server → sentry); never its version.
    const [scope, base] = pkg.startsWith('@') ? pkg.slice(1).split('/') : [undefined, pkg]
    const words = (base ?? '').replace(/@[^@]*$/, '').split(/[-_.]/)
    const fromPath = isServerPath(parts, Math.max(pkgIndex, 0)) ? nameFromLocalPath(pkg) : ''
    name = fromPath || meaningful(words) || meaningful([scope ?? ''])
  }
  return BOT_TOOL_NAME_PATTERN.test(name) ? name : 'tool'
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
