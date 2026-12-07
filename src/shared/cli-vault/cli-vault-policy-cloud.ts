import type { CliCommandClassification } from './cli-vault-policy'
import type { CliVaultCustomConfig } from './cli-vault-types'

function extractPositionals(args: readonly string[]): string[] {
  const out: string[] = []
  let skipNext = false
  for (const arg of args) {
    if (skipNext) {
      skipNext = false
      continue
    }
    if (arg === '--') {
      break
    }
    if (arg.startsWith('-')) {
      if (
        !arg.includes('=') &&
        (arg === '-n' ||
          arg === '--namespace' ||
          arg === '-c' ||
          arg === '--context' ||
          arg === '-o' ||
          arg === '--output' ||
          arg === '-a' ||
          arg === '--app' ||
          arg === '--project' ||
          arg === '--profile')
      ) {
        skipNext = true
      }
      continue
    }
    out.push(arg.toLowerCase())
  }
  return out
}

function matchesPrefixList(positionals: readonly string[], prefixes: readonly string[]): boolean {
  const joined = positionals.join(' ')
  return prefixes.some((raw) => {
    const p = raw.trim().toLowerCase()
    return p.length > 0 && (joined === p || joined.startsWith(`${p} `))
  })
}

export function classifyEasCommand(args: readonly string[]): CliCommandClassification {
  const pos = extractPositionals(args)
  const summary = `eas ${pos.slice(0, 3).join(' ')}`.trim()
  if (pos[0] === 'credentials' || pos[0] === 'secret' || pos[0] === 'env:pull') {
    return { kind: 'denied', reason: `EAS command "${summary}" can expose secrets or credentials.` }
  }
  if (
    pos[0] === 'whoami' ||
    pos[0] === 'project:info' ||
    pos[0] === 'build:list' ||
    pos[0] === 'build:view' ||
    pos[0] === 'update:list' ||
    pos[0] === 'update:view' ||
    pos[0] === 'channel:list' ||
    pos[0] === 'channel:view' ||
    pos[0] === 'branch:list' ||
    pos[0] === 'branch:view' ||
    pos[0] === 'submit:list'
  ) {
    return { kind: 'readonly', summary }
  }
  return { kind: 'mutating', summary }
}

export function classifyVercelCommand(args: readonly string[]): CliCommandClassification {
  const pos = extractPositionals(args)
  const summary = `vercel ${pos.slice(0, 3).join(' ')}`.trim()
  if (pos[0] === 'env' && (pos[1] === 'pull' || pos[1] === 'ls')) {
    return { kind: 'denied', reason: 'Pulling Vercel environment secrets is blocked.' }
  }
  if (
    pos[0] === 'whoami' ||
    pos[0] === 'ls' ||
    pos[0] === 'list' ||
    pos[0] === 'inspect' ||
    pos[0] === 'logs' ||
    (pos[0] === 'projects' && pos[1] === 'ls') ||
    (pos[0] === 'domains' && (pos[1] === 'ls' || pos[1] === 'inspect'))
  ) {
    return { kind: 'readonly', summary }
  }
  return { kind: 'mutating', summary }
}

export function classifyFlyCommand(args: readonly string[]): CliCommandClassification {
  const pos = extractPositionals(args)
  const summary = `flyctl ${pos.slice(0, 3).join(' ')}`.trim()
  if (
    (pos[0] === 'auth' && pos[1] === 'token') ||
    (pos[0] === 'tokens' && pos[1] !== 'list') ||
    pos[0] === 'ssh'
  ) {
    return { kind: 'denied', reason: `Fly.io command "${summary}" can expose tokens or shells.` }
  }
  if (
    (pos[0] === 'auth' && pos[1] === 'whoami') ||
    pos[0] === 'status' ||
    pos[0] === 'logs' ||
    pos[0] === 'checks' ||
    (pos[0] === 'apps' && pos[1] === 'list') ||
    (pos[0] === 'machines' && (pos[1] === 'list' || pos[1] === 'status')) ||
    (pos[0] === 'secrets' && pos[1] === 'list')
  ) {
    return { kind: 'readonly', summary }
  }
  return { kind: 'mutating', summary }
}

export function classifySupabaseCommand(args: readonly string[]): CliCommandClassification {
  const pos = extractPositionals(args)
  const summary = `supabase ${pos.slice(0, 3).join(' ')}`.trim()
  if (pos[0] === 'secrets' && pos[1] !== 'list') {
    return { kind: 'mutating', summary }
  }
  if (
    pos[0] === 'status' ||
    (pos[0] === 'projects' && pos[1] === 'list') ||
    (pos[0] === 'orgs' && pos[1] === 'list') ||
    (pos[0] === 'functions' && pos[1] === 'list') ||
    (pos[0] === 'migration' && pos[1] === 'list') ||
    (pos[0] === 'secrets' && pos[1] === 'list')
  ) {
    return { kind: 'readonly', summary }
  }
  return { kind: 'mutating', summary }
}

export function classifyKubectlCommand(args: readonly string[]): CliCommandClassification {
  const pos = extractPositionals(args)
  const summary = `kubectl ${pos.slice(0, 3).join(' ')}`.trim()
  if (
    (pos[0] === 'get' || pos[0] === 'describe') &&
    (pos[1] === 'secret' || pos[1] === 'secrets' || pos[1]?.startsWith('secret/'))
  ) {
    return { kind: 'denied', reason: 'Reading Kubernetes Secret objects is blocked.' }
  }
  if (pos[0] === 'config' && pos[1] === 'view') {
    return { kind: 'denied', reason: 'Viewing raw kubeconfig credentials is blocked.' }
  }
  if (
    pos[0] === 'get' ||
    pos[0] === 'describe' ||
    pos[0] === 'logs' ||
    pos[0] === 'top' ||
    pos[0] === 'cluster-info' ||
    pos[0] === 'version' ||
    (pos[0] === 'config' && (pos[1] === 'current-context' || pos[1] === 'get-contexts'))
  ) {
    return { kind: 'readonly', summary }
  }
  return { kind: 'mutating', summary }
}

export function classifyDockerCommand(args: readonly string[]): CliCommandClassification {
  const pos = extractPositionals(args)
  const summary = `docker ${pos.slice(0, 3).join(' ')}`.trim()
  if (pos[0] === 'login') {
    return { kind: 'denied', reason: 'Interactive docker login is only allowed from Settings.' }
  }
  if (
    pos[0] === 'ps' ||
    pos[0] === 'images' ||
    pos[0] === 'info' ||
    pos[0] === 'version' ||
    pos[0] === 'logs' ||
    pos[0] === 'inspect' ||
    pos[0] === 'stats'
  ) {
    return { kind: 'readonly', summary }
  }
  return { kind: 'mutating', summary }
}

const DEFAULT_CUSTOM_DENIED = ['token', 'print-token', 'auth token', 'configure', 'credentials']

export function classifyCustomCliCommand(
  args: readonly string[],
  customConfig?: CliVaultCustomConfig
): CliCommandClassification {
  const binary = customConfig?.binary.trim() || 'custom'
  const pos = extractPositionals(args)
  const summary = `${binary} ${pos.slice(0, 3).join(' ')}`.trim()
  const denied = [...DEFAULT_CUSTOM_DENIED, ...(customConfig?.deniedSubcommands ?? [])]
  if (matchesPrefixList(pos, denied)) {
    return {
      kind: 'denied',
      reason: `Custom CLI command "${summary}" matches a blocked credential subcommand.`
    }
  }
  if (
    customConfig?.readonlySubcommands &&
    matchesPrefixList(pos, customConfig.readonlySubcommands)
  ) {
    return { kind: 'readonly', summary }
  }
  return { kind: 'mutating', summary }
}
