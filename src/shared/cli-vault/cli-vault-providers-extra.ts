import path from 'node:path'
import type { CliVaultCustomConfig, CliVaultProviderId } from './cli-vault-types'
import type { CliVaultProviderSpec } from './cli-vault-providers'

const EXTRA_SKIP_DIRS = new Set(['logs', 'cache', 'tmp', 'temp', 'plugins', 'node_modules'])

function extraDefaultFilter(rel: string): boolean {
  if (rel.split('/').some((part) => EXTRA_SKIP_DIRS.has(part) || part === '.git')) {
    return false
  }
  return !rel.endsWith('.log') && !rel.endsWith('.lock')
}

function xdgDir(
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

export type ExtraCliVaultProviderId =
  | 'eas'
  | 'vercel'
  | 'fly'
  | 'supabase'
  | 'kubectl'
  | 'docker'
  | 'custom'

export const EXTRA_CLI_VAULT_PROVIDER_SPECS: Record<ExtraCliVaultProviderId, CliVaultProviderSpec> =
  {
    eas: {
      id: 'eas',
      displayName: 'Expo / EAS CLI',
      binary: 'eas',
      resolveNativeConfigDir: (homeDir, env) =>
        env.EXPO_HOME?.trim() || path.join(homeDir, '.expo'),
      buildIsolatedEnv: (dir) => ({ EXPO_HOME: dir, HOME: dir }),
      loginArgs: ['login'],
      statusArgs: ['whoami'],
      shouldSealRelativePath: (rel) => extraDefaultFilter(rel) && rel.endsWith('.json'),
      homeCredentialSubpaths: ['.expo']
    },
    vercel: {
      id: 'vercel',
      displayName: 'Vercel CLI',
      binary: 'vercel',
      resolveNativeConfigDir: (homeDir, env, platform) => {
        if (platform === 'darwin') {
          return path.join(homeDir, 'Library', 'Application Support', 'com.vercel.cli')
        }
        if (platform === 'win32' && env.APPDATA) {
          return path.join(env.APPDATA, 'com.vercel.cli', 'Data')
        }
        const dataHome = env.XDG_DATA_HOME?.trim() || path.join(homeDir, '.local', 'share')
        return path.join(dataHome, 'com.vercel.cli')
      },
      buildIsolatedEnv: (dir) => ({ XDG_DATA_HOME: dir, XDG_CONFIG_HOME: dir, HOME: dir }),
      loginArgs: ['login'],
      statusArgs: ['whoami'],
      shouldSealRelativePath: (rel) => extraDefaultFilter(rel) && rel.endsWith('.json'),
      homeCredentialSubpaths: ['.local/share/com.vercel.cli', '.config/vercel']
    },
    fly: {
      id: 'fly',
      displayName: 'Fly.io CLI',
      binary: 'flyctl',
      resolveNativeConfigDir: (homeDir, env) =>
        env.FLY_CONFIG_DIR?.trim() || path.join(homeDir, '.fly'),
      buildIsolatedEnv: (dir) => ({ FLY_CONFIG_DIR: dir, HOME: dir }),
      loginArgs: ['auth', 'login'],
      statusArgs: ['auth', 'whoami'],
      shouldSealRelativePath: (rel) =>
        extraDefaultFilter(rel) &&
        (rel.endsWith('.yml') || rel.endsWith('.yaml') || rel.endsWith('.json')),
      homeCredentialSubpaths: ['.fly']
    },
    supabase: {
      id: 'supabase',
      displayName: 'Supabase CLI',
      binary: 'supabase',
      resolveNativeConfigDir: (homeDir, env, platform) =>
        xdgDir(homeDir, env, platform, 'supabase'),
      buildIsolatedEnv: (dir) => ({ XDG_CONFIG_HOME: dir, HOME: dir }),
      loginArgs: ['login'],
      statusArgs: ['projects', 'list'],
      shouldSealRelativePath: (rel) => extraDefaultFilter(rel),
      homeCredentialSubpaths: ['.config/supabase', '.supabase']
    },
    kubectl: {
      id: 'kubectl',
      displayName: 'Kubernetes (kubectl)',
      binary: 'kubectl',
      resolveNativeConfigDir: (homeDir) => path.join(homeDir, '.kube'),
      buildIsolatedEnv: (dir) => ({ KUBECONFIG: path.join(dir, 'config'), HOME: dir }),
      loginArgs: ['config', 'current-context'],
      statusArgs: ['config', 'current-context'],
      shouldSealRelativePath: (rel) =>
        rel === 'config' ||
        (extraDefaultFilter(rel) && (rel.endsWith('.yaml') || rel.endsWith('.yml'))),
      homeCredentialSubpaths: ['.kube']
    },
    docker: {
      id: 'docker',
      displayName: 'Docker CLI',
      binary: 'docker',
      resolveNativeConfigDir: (homeDir, env) =>
        env.DOCKER_CONFIG?.trim() || path.join(homeDir, '.docker'),
      buildIsolatedEnv: (dir) => ({ DOCKER_CONFIG: dir, HOME: dir }),
      loginArgs: ['login'],
      statusArgs: ['info'],
      shouldSealRelativePath: (rel) => rel === 'config.json',
      homeCredentialSubpaths: ['.docker']
    },
    custom: {
      id: 'custom',
      displayName: 'Custom CLI',
      binary: 'custom',
      resolveNativeConfigDir: (homeDir) => homeDir,
      buildIsolatedEnv: (dir) => ({ HOME: dir, XDG_CONFIG_HOME: path.join(dir, '.config') }),
      loginArgs: [],
      statusArgs: [],
      shouldSealRelativePath: (rel) => extraDefaultFilter(rel),
      homeCredentialSubpaths: []
    }
  }

export function buildCustomProviderSpec(
  base: CliVaultProviderSpec,
  customConfig: CliVaultCustomConfig,
  subdir: string
): CliVaultProviderSpec {
  const nativeRel = customConfig.nativePath.trim()
  const configEnvVar = customConfig.configEnvVar?.trim()
  return {
    ...base,
    displayName: `Custom (${customConfig.binary.trim()})`,
    binary: customConfig.binary.trim(),
    resolveNativeConfigDir: (homeDir) => path.join(homeDir, ...nativeRel.split('/')),
    buildIsolatedEnv: (dir) => {
      const env: Record<string, string> = {
        HOME: dir,
        XDG_CONFIG_HOME: path.join(dir, '.config')
      }
      if (configEnvVar) {
        env[configEnvVar] = subdir ? path.join(dir, ...subdir.split('/')) : dir
      }
      return env
    },
    homeCredentialSubpaths: [nativeRel]
  }
}

export function extraMaterializedSubdir(
  provider: CliVaultProviderId,
  customConfig?: CliVaultCustomConfig
): string {
  if (provider === 'supabase') {
    return 'supabase'
  }
  if (provider === 'vercel') {
    return 'com.vercel.cli'
  }
  if (provider === 'custom' && customConfig) {
    if (customConfig.materializedSubdir?.trim()) {
      return customConfig.materializedSubdir.trim()
    }
    if (!customConfig.configEnvVar?.trim()) {
      return customConfig.nativePath.trim()
    }
  }
  return ''
}
