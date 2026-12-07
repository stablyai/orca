import path from 'node:path'
import type { CliVaultCustomConfig, CliVaultProviderId } from './cli-vault-types'
import {
  buildCustomProviderSpec,
  EXTRA_CLI_VAULT_PROVIDER_SPECS,
  extraMaterializedSubdir
} from './cli-vault-providers-extra'

export type CliVaultProviderSpec = {
  id: CliVaultProviderId
  displayName: string
  binary: string
  /** Subpath under home / APPDATA where this CLI stores its native credentials. */
  resolveNativeConfigDir: (
    homeDir: string,
    env: NodeJS.ProcessEnv,
    platform: NodeJS.Platform
  ) => string
  /** Environment overrides pointing the CLI at an ephemeral materialized config dir. */
  buildIsolatedEnv: (materializedDir: string, platform: NodeJS.Platform) => Record<string, string>
  /** Interactive login command run ONLY by the human from Settings (never by agents). */
  loginArgs: string[]
  /** Quick read-only auth check command. */
  statusArgs: string[]
  /** Whether a relative path inside the config dir should be included in the sealed bundle. */
  shouldSealRelativePath: (relativePosixPath: string) => boolean
  /** Relative paths under `$HOME` that OS sandboxes should hide from agent shells. */
  homeCredentialSubpaths: string[]
}

const SKIP_DIRS = new Set(['logs', 'cache', 'cli/cache', 'tmp', 'temp', 'plugins', 'node_modules'])

function defaultFilter(relativePosixPath: string): boolean {
  const parts = relativePosixPath.split('/')
  if (parts.some((part) => SKIP_DIRS.has(part) || part === '.git')) {
    return false
  }
  if (relativePosixPath.endsWith('.log') || relativePosixPath.endsWith('.lock')) {
    return false
  }
  return true
}

function xdgConfigDir(
  homeDir: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  subdir: string
): string {
  if (platform === 'win32' && env.APPDATA) {
    return path.join(env.APPDATA, subdir)
  }
  const base = env.XDG_CONFIG_HOME?.trim() || path.join(homeDir, '.config')
  return path.join(base, subdir)
}

export const CLI_VAULT_PROVIDER_SPECS: Record<CliVaultProviderId, CliVaultProviderSpec> = {
  aws: {
    id: 'aws',
    displayName: 'AWS CLI',
    binary: 'aws',
    resolveNativeConfigDir: (homeDir) => path.join(homeDir, '.aws'),
    buildIsolatedEnv: (dir) => ({
      AWS_CONFIG_FILE: path.join(dir, '.aws', 'config'),
      AWS_SHARED_CREDENTIALS_FILE: path.join(dir, '.aws', 'credentials'),
      AWS_SSO_CACHE_DIR: path.join(dir, '.aws', 'sso', 'cache'),
      AWS_CLI_AUTO_PROMPT: 'off',
      AWS_PAGER: '',
      HOME: dir
    }),
    loginArgs: ['sso', 'login'],
    statusArgs: ['sts', 'get-caller-identity'],
    shouldSealRelativePath: (rel) =>
      rel === 'config' ||
      rel === 'credentials' ||
      (rel.startsWith('sso/cache/') && rel.endsWith('.json')) ||
      (rel.startsWith('cli/cache/') && rel.endsWith('.json')),
    homeCredentialSubpaths: ['.aws']
  },
  gh: {
    id: 'gh',
    displayName: 'GitHub CLI',
    binary: 'gh',
    resolveNativeConfigDir: (homeDir, env, platform) =>
      env.GH_CONFIG_DIR?.trim() || xdgConfigDir(homeDir, env, platform, 'gh'),
    buildIsolatedEnv: (dir) => ({
      GH_CONFIG_DIR: dir,
      GH_PROMPT_DISABLED: '1',
      GH_NO_UPDATE_NOTIFIER: '1'
    }),
    loginArgs: ['auth', 'login', '--web'],
    statusArgs: ['auth', 'status'],
    shouldSealRelativePath: (rel) =>
      defaultFilter(rel) &&
      (rel.endsWith('.yml') || rel.endsWith('.yaml') || rel.endsWith('.json')),
    homeCredentialSubpaths: ['.config/gh']
  },
  gcloud: {
    id: 'gcloud',
    displayName: 'Google Cloud CLI',
    binary: 'gcloud',
    resolveNativeConfigDir: (homeDir, env, platform) =>
      env.CLOUDSDK_CONFIG?.trim() || xdgConfigDir(homeDir, env, platform, 'gcloud'),
    buildIsolatedEnv: (dir) => ({
      CLOUDSDK_CONFIG: dir,
      CLOUDSDK_CORE_DISABLE_PROMPTS: '1'
    }),
    loginArgs: ['auth', 'login', '--brief'],
    statusArgs: ['auth', 'list', '--format=value(account)'],
    shouldSealRelativePath: (rel) => {
      if (rel.startsWith('logs/') || rel.startsWith('virtenv/') || rel.startsWith('gce')) {
        return false
      }
      if (
        rel === 'credentials.db' ||
        rel === 'access_tokens.db' ||
        rel === 'application_default_credentials.json' ||
        rel === 'active_config' ||
        rel === 'properties' ||
        rel.startsWith('configurations/')
      ) {
        return true
      }
      return false
    },
    homeCredentialSubpaths: ['.config/gcloud']
  },
  sentry: {
    id: 'sentry',
    displayName: 'Sentry CLI',
    binary: 'sentry',
    resolveNativeConfigDir: (homeDir, env, platform) =>
      xdgConfigDir(homeDir, env, platform, 'sentry'),
    buildIsolatedEnv: (dir) => ({
      XDG_CONFIG_HOME: dir,
      HOME: dir
    }),
    loginArgs: ['auth', 'login'],
    statusArgs: ['auth', 'status'],
    shouldSealRelativePath: (rel) =>
      defaultFilter(rel) &&
      (rel === 'cli.db' ||
        rel === 'sentry/cli.db' ||
        rel.endsWith('.db') ||
        rel.endsWith('.json') ||
        rel.endsWith('.toml') ||
        rel.endsWith('rc')),
    homeCredentialSubpaths: ['.config/sentry', '.sentry']
  },
  twilio: {
    id: 'twilio',
    displayName: 'Twilio CLI',
    binary: 'twilio',
    resolveNativeConfigDir: (homeDir, env) =>
      env.TWILIO_CONFIG_DIR?.trim() || path.join(homeDir, '.twilio-cli'),
    buildIsolatedEnv: (dir) => ({
      TWILIO_CONFIG_DIR: dir,
      HOME: dir,
      TWILIO_DISABLE_UPDATE_CHECK: 'true'
    }),
    loginArgs: ['login'],
    statusArgs: ['profiles:list'],
    shouldSealRelativePath: (rel) =>
      defaultFilter(rel) && (rel === 'config.json' || rel.endsWith('.json')),
    homeCredentialSubpaths: ['.twilio-cli']
  },
  stripe: {
    id: 'stripe',
    displayName: 'Stripe CLI',
    binary: 'stripe',
    resolveNativeConfigDir: (homeDir, env, platform) =>
      xdgConfigDir(homeDir, env, platform, 'stripe'),
    buildIsolatedEnv: (dir) => ({
      XDG_CONFIG_HOME: dir,
      HOME: dir,
      STRIPE_CLI_TELEMETRY_OPTOUT: '1'
    }),
    loginArgs: ['login'],
    statusArgs: ['config', '--list'],
    shouldSealRelativePath: (rel) =>
      defaultFilter(rel) && (rel.endsWith('.toml') || rel.endsWith('.json')),
    homeCredentialSubpaths: ['.config/stripe']
  },
  ...EXTRA_CLI_VAULT_PROVIDER_SPECS
}

export function getCliVaultProviderSpec(
  provider: CliVaultProviderId,
  customConfig?: CliVaultCustomConfig
): CliVaultProviderSpec {
  const base = CLI_VAULT_PROVIDER_SPECS[provider]
  if (provider !== 'custom' || !customConfig) {
    return base
  }
  return buildCustomProviderSpec(
    base,
    customConfig,
    materializedSubdirForProvider(provider, customConfig)
  )
}

/**
 * Returns the relative subdirectory inside the ephemeral materialized root where sealed files
 * should be placed (e.g. `.aws` for AWS CLI v2 SSO cache, `sentry` under `XDG_CONFIG_HOME`).
 */
export function materializedSubdirForProvider(
  provider: CliVaultProviderId,
  customConfig?: CliVaultCustomConfig
): string {
  if (provider === 'aws') {
    return '.aws'
  }
  if (provider === 'sentry') {
    return 'sentry'
  }
  if (provider === 'stripe') {
    return 'stripe'
  }
  return extraMaterializedSubdir(provider, customConfig)
}
