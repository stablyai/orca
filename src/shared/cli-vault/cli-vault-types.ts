import type {
  BrowserPasswordAgentAccess,
  BrowserPasswordAgentAuditCaller
} from '../browser/passwords/browser-password-agent-access'
import type { VaultScope } from '../agent-secrets/vault-scope'
import type { ApiKeyDayUsage } from '../api-keys/api-key-use-limits'

export const CLI_VAULT_PROVIDERS = [
  'aws',
  'gh',
  'gcloud',
  'sentry',
  'twilio',
  'stripe',
  'eas',
  'vercel',
  'fly',
  'supabase',
  'kubectl',
  'docker',
  'custom'
] as const
export type CliVaultProviderId = (typeof CLI_VAULT_PROVIDERS)[number]

/** Configuration for a user-defined (`custom`) vaulted CLI profile. */
export type CliVaultCustomConfig = {
  /** Executable name on PATH (never a path or shell interpreter, e.g. `doppler`, `wrangler`, `npm`). */
  binary: string
  /** Relative path under `$HOME` where credentials live (dir or single file, e.g. `.config/doppler` or `.npmrc`). */
  nativePath: string
  /** Optional env var pointing the CLI to the materialized dir (e.g. `DOPPLER_CONFIG_DIR`). Defaults to `HOME` + `XDG_CONFIG_HOME`. */
  configEnvVar?: string
  /** Optional relative subdirectory inside the materialized dir where sealed files should be placed. */
  materializedSubdir?: string
  sourceKind?: 'file' | 'directory'
  /** Subcommand prefixes treated as read-only when accessMode is `allow-readonly` (e.g. `['list', 'get', 'whoami']`). */
  readonlySubcommands?: string[]
  /** Subcommand prefixes unconditionally blocked to prevent token exfiltration (e.g. `['token', 'configure']`). */
  deniedSubcommands?: string[]
}

export type CliVaultAccessMode = 'never' | 'ask' | 'allow-readonly'

export const CLI_VAULT_NAME_MAX = 64
export const CLI_VAULT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024
export const CLI_VAULT_DEFAULT_TIMEOUT_MS = 60_000
export const CLI_VAULT_MAX_TIMEOUT_MS = 300_000
export const CLI_VAULT_RPC_TIMEOUT_MS = 360_000
export const CLI_VAULT_MAX_BUNDLE_FILES = 64
export const CLI_VAULT_MAX_FILE_BYTES = 2 * 1024 * 1024
export const CLI_VAULT_MAX_TOTAL_BYTES = 8 * 1024 * 1024
export const CLI_VAULT_DEFAULT_DAILY_LIMIT: number | null = null
export const CLI_VAULT_SUGGESTED_DAILY_LIMIT = 200

export type CliVaultEntry = {
  id: string
  name: string
  provider: CliVaultProviderId
  accountLabel: string
  /** Optional default CLI flags prepended safely (e.g. `['--profile', 'Production']`). */
  defaultArgs: string[]
  /** Access rule for agents: `never`, `ask` (default), or `allow-readonly` (reads auto-allowed, writes ask). */
  accessMode: CliVaultAccessMode
  /** Optional verified-bot allowlist matching API keys & browser passwords. */
  botAccess?: BrowserPasswordAgentAccess
  dailyLimit: number | null
  usage: ApiKeyDayUsage | null
  /** Relative file names stored sealed inside this profile's vault bundle (never contents). */
  fileNames: string[]
  /** Present only when `provider === 'custom'`. */
  customConfig?: CliVaultCustomConfig
  /** Optional scope (`global` when omitted, or `project` / `folder`). */
  scope?: VaultScope
  bundleRevision?: number
  createdAt: number
  updatedAt: number
  lastUsedAt: number | null
}

/** Safe agent-facing view: metadata and policy only, never paths, tokens, or file contents. */
export type CliVaultAgentView = {
  name: string
  provider: CliVaultProviderId
  accountLabel: string
  accessMode: CliVaultAccessMode
  dailyLimit: number | null
  usedToday: number
  scope?: VaultScope
}

export type CliVaultStatus = { available: true } | { available: false; reason: string }

export type CliVaultStoreFailure =
  | { ok: false; reason: 'not-found' }
  | { ok: false; reason: 'duplicate'; message: string }
  | { ok: false; reason: 'invalid'; message: string }
  | { ok: false; reason: 'stale'; message: string }
  | { ok: false; reason: 'unavailable'; message: string }

export type CliVaultStoreResult<T> = { ok: true; value: T } | CliVaultStoreFailure

export type CliVaultSaveResult =
  | { ok: true; entry: CliVaultEntry; warning?: string }
  | CliVaultStoreFailure

export type CliVaultImportInput = {
  name: string
  provider: CliVaultProviderId
  accountLabel?: string
  defaultArgs?: string[]
  accessMode?: CliVaultAccessMode
  dailyLimit?: number | null
  scope?: VaultScope
  customConfig?: CliVaultCustomConfig
  /** When true, securely deletes the plaintext source files from the user's home after sealing. */
  removeSourceAfterImport?: boolean
}

export type CliVaultUpsertBundleInput = {
  name: string
  provider: CliVaultProviderId
  accountLabel: string
  defaultArgs?: string[]
  accessMode?: CliVaultAccessMode
  dailyLimit?: number | null
  scope?: VaultScope
  customConfig?: CliVaultCustomConfig
  files: Record<string, Buffer>
}

export type CliVaultUpdateInput = {
  id: string
  name: string
  accountLabel?: string
  defaultArgs?: string[]
  accessMode: CliVaultAccessMode
  botAccess?: BrowserPasswordAgentAccess
  dailyLimit: number | null
  scope?: VaultScope
  customConfig?: CliVaultCustomConfig
}

export type CliVaultListResult =
  | { status: 'ok'; profiles: CliVaultAgentView[] }
  | { status: 'denied' | 'failed'; detail: string }

export type CliVaultRunFailureStatus =
  | 'denied'
  | 'blocked_secret_exfil'
  | 'no_profile'
  | 'daily_limit_reached'
  | 'invalid_request'
  | 'timeout'
  | 'too_large'
  | 'failed'

export type CliVaultRunResult =
  | {
      status: 'ok'
      exitCode: number
      stdout: string
      stderr: string
      truncated: boolean
      classification: 'readonly' | 'mutating'
      outputWithheld?: boolean
      outputWithheldReason?: string
      warning?: string
    }
  | { status: CliVaultRunFailureStatus; detail: string }

export type CliVaultAuditApproval =
  | 'none'
  | 'readonly-rule'
  | 'allow-rule'
  | 'touch-id'
  | 'dialog'
  | 'e2e'
  | 'declined'

export type CliVaultAuditRecord = {
  at: number
  entryId: string | null
  profileName: string
  provider: CliVaultProviderId | 'unknown'
  caller: BrowserPasswordAgentAuditCaller
  action: 'cli-run' | 'cli-import' | 'cli-signin'
  classification?: 'readonly' | 'mutating' | 'denied'
  /** Command summary with sensitive flags omitted (subcommand path only). */
  commandSummary?: string
  approval: CliVaultAuditApproval
  useId?: string
  result: string
}

export function isCliVaultProviderId(value: unknown): value is CliVaultProviderId {
  return typeof value === 'string' && CLI_VAULT_PROVIDERS.some((provider) => provider === value)
}

export function isCliVaultAccessMode(value: unknown): value is CliVaultAccessMode {
  return value === 'never' || value === 'ask' || value === 'allow-readonly'
}

export function validateCliVaultProfileName(name: string): string | null {
  const trimmed = name.trim()
  if (trimmed.length === 0) {
    return 'Profile name is required.'
  }
  if (trimmed.length > CLI_VAULT_NAME_MAX) {
    return `Profile name must be at most ${CLI_VAULT_NAME_MAX} characters.`
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(trimmed)) {
    return 'Profile name may only contain letters, digits, dots, hyphens, and underscores.'
  }
  return null
}

const DISALLOWED_CUSTOM_BINARIES = new Set([
  'sh',
  'bash',
  'zsh',
  'fish',
  'dash',
  'ksh',
  'csh',
  'pwsh',
  'powershell',
  'cmd',
  'cmd.exe',
  'env',
  'printenv',
  'cat',
  'head',
  'tail',
  'less',
  'more',
  'cp',
  'mv',
  'tar',
  'zip',
  'base64',
  'xxd',
  'strings',
  'grep',
  'awk',
  'sed',
  'find',
  'python',
  'python3',
  'node',
  'ruby',
  'perl',
  'php',
  'lua',
  'curl',
  'wget'
])

const CUSTOM_ENV_VAR_RE = /^[A-Z_][A-Z0-9_]{0,63}$/
const CUSTOM_BINARY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/

function isSafeRelativeHomePath(relPath: string): boolean {
  if (!relPath || relPath.length > 256 || relPath.includes('\0') || relPath.includes('\\')) {
    return false
  }
  if (relPath.startsWith('/')) {
    return false
  }
  return relPath.split('/').every((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
}

export function validateCliVaultCustomConfig(
  config: CliVaultCustomConfig | undefined
): string | null {
  if (!config) {
    return 'Custom CLI configuration is required.'
  }
  const binary = config.binary.trim()
  if (!CUSTOM_BINARY_RE.test(binary)) {
    return 'Binary must be a single executable name (letters, digits, dots, hyphens, underscores).'
  }
  if (DISALLOWED_CUSTOM_BINARIES.has(binary.toLowerCase())) {
    return `Binary "${binary}" is a shell or general utility and cannot be registered as a vaulted CLI.`
  }
  const nativePath = config.nativePath.trim()
  if (!isSafeRelativeHomePath(nativePath)) {
    return 'Credential path must be a safe relative path under your home folder (e.g. .config/doppler or .npmrc).'
  }
  if (config.configEnvVar?.trim() && !CUSTOM_ENV_VAR_RE.test(config.configEnvVar.trim())) {
    return 'Config environment variable must use uppercase letters, digits, and underscores.'
  }
  if (
    config.materializedSubdir?.trim() &&
    !isSafeRelativeHomePath(config.materializedSubdir.trim())
  ) {
    return 'Materialized subdirectory must be a safe relative path.'
  }
  return null
}
