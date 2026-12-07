import type { CliCommandClassification } from './cli-vault-policy'

function normalizeFlag(arg: string): string {
  return arg.trim().toLowerCase()
}

function positionalTokens(args: readonly string[], valueFlags: ReadonlySet<string>): string[] {
  const tokens: string[] = []
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? ''
    if (arg === '--') {
      break
    }
    if (arg.startsWith('-')) {
      const flagName = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg
      if (!arg.includes('=') && valueFlags.has(flagName)) {
        i += 1
      }
      continue
    }
    tokens.push(arg)
  }
  return tokens
}

const AWS_VALUE_FLAGS = new Set([
  '--profile',
  '--region',
  '--output',
  '--endpoint-url',
  '--color',
  '--query',
  '--cli-read-timeout',
  '--cli-connect-timeout'
])

const AWS_DENIED_OPS = new Set([
  'secretsmanager:get-secret-value',
  'secretsmanager:batch-get-secret-value',
  'secretsmanager:get-random-password',
  'ssm:get-parameter',
  'ssm:get-parameters',
  'ssm:get-parameters-by-path',
  'sts:get-session-token',
  'sts:get-federation-token',
  'sts:assume-role',
  'sts:assume-role-with-web-identity',
  'sts:assume-role-with-saml',
  'sso:get-role-credentials',
  'iam:create-access-key',
  'configure:get',
  'configure:export-credentials',
  'configure:list'
])

const AWS_READONLY_PREFIXES = ['describe-', 'list-', 'get-', 'head-', 'batch-get-', 'lookup-']

export function classifyAwsCommand(args: readonly string[]): CliCommandClassification {
  const pos = positionalTokens(args, AWS_VALUE_FLAGS)
  const service = (pos[0] ?? '').toLowerCase()
  const op = (pos[1] ?? '').toLowerCase()
  const pair = `${service}:${op}`
  if (!service) {
    return { kind: 'denied', reason: 'AWS command must name a service and operation.' }
  }
  if (AWS_DENIED_OPS.has(pair) || service === 'configure') {
    return {
      kind: 'denied',
      reason: `AWS operation "${`${service} ${op}`.trim()}" can return raw credentials or secret values and is blocked.`
    }
  }
  const summary = `aws ${service}${op ? ` ${op}` : ''}`
  if (
    pair === 'sts:get-caller-identity' ||
    pair === 's3:ls' ||
    pair === 'logs:tail' ||
    pair === 'logs:filter-log-events' ||
    AWS_READONLY_PREFIXES.some((prefix) => op.startsWith(prefix))
  ) {
    return { kind: 'readonly', summary }
  }
  return { kind: 'mutating', summary }
}

const GH_VALUE_FLAGS = new Set([
  '-R',
  '--repo',
  '--hostname',
  '-H',
  '--jq',
  '-q',
  '--template',
  '-t'
])

export function classifyGhCommand(args: readonly string[]): CliCommandClassification {
  const pos = positionalTokens(args, GH_VALUE_FLAGS)
  const cmd = (pos[0] ?? '').toLowerCase()
  const sub = (pos[1] ?? '').toLowerCase()
  if (!cmd) {
    return { kind: 'denied', reason: 'GitHub CLI command must name a subcommand.' }
  }
  if (
    (cmd === 'auth' &&
      (sub === 'token' || sub === 'login' || sub === 'logout' || sub === 'refresh')) ||
    cmd === 'secret' ||
    cmd === 'variable' ||
    cmd === 'alias' ||
    cmd === 'extension' ||
    cmd === 'config' ||
    cmd === 'ssh-key' ||
    cmd === 'gpg-key'
  ) {
    return {
      kind: 'denied',
      reason: `GitHub CLI command "${`gh ${cmd} ${sub}`.trim()}" is blocked to protect credentials and CLI configuration.`
    }
  }
  const summary = `gh ${cmd}${sub ? ` ${sub}` : ''}`
  if ((cmd === 'auth' && sub === 'status') || cmd === 'search' || cmd === 'status') {
    return { kind: 'readonly', summary }
  }
  if (
    ['pr', 'issue', 'run', 'release', 'repo', 'workflow'].includes(cmd) &&
    ['list', 'view', 'status', 'checks', 'diff'].includes(sub)
  ) {
    return { kind: 'readonly', summary }
  }
  if (cmd === 'api') {
    const hasWriteFlag = args.some((arg, idx) => {
      const lower = normalizeFlag(arg)
      if (
        lower === '-f' ||
        lower === '-F' ||
        lower === '--field' ||
        lower === '--raw-field' ||
        lower === '--input'
      ) {
        return true
      }
      if (lower === '-x' || lower === '--method') {
        const method = (args[idx + 1] ?? '').toUpperCase()
        return method !== 'GET' && method !== 'HEAD'
      }
      if (lower.startsWith('--method=') || lower.startsWith('-x=')) {
        const method = lower.slice(lower.indexOf('=') + 1).toUpperCase()
        return method !== 'GET' && method !== 'HEAD'
      }
      return false
    })
    return hasWriteFlag ? { kind: 'mutating', summary } : { kind: 'readonly', summary }
  }
  return { kind: 'mutating', summary }
}

const GCLOUD_VALUE_FLAGS = new Set([
  '--project',
  '--account',
  '--configuration',
  '--format',
  '--filter',
  '--limit',
  '--sort-by',
  '--region',
  '--zone'
])

export function classifyGcloudCommand(args: readonly string[]): CliCommandClassification {
  if (args.some((arg) => normalizeFlag(arg).startsWith('--impersonate-service-account'))) {
    return {
      kind: 'denied',
      reason: 'Service account impersonation is blocked through the CLI vault.'
    }
  }
  const pos = positionalTokens(args, GCLOUD_VALUE_FLAGS)
  const joined = pos.map((t) => t.toLowerCase()).join(' ')
  if (!joined) {
    return { kind: 'denied', reason: 'gcloud command must name a subcommand.' }
  }
  if (
    joined.startsWith('auth print-access-token') ||
    joined.startsWith('auth print-identity-token') ||
    joined.startsWith('auth application-default print-access-token') ||
    joined.startsWith('auth login') ||
    joined.startsWith('auth activate-service-account') ||
    joined.startsWith('auth revoke') ||
    joined.startsWith('secrets versions access') ||
    joined.startsWith('iam service-accounts keys create')
  ) {
    return {
      kind: 'denied',
      reason: `gcloud command "${pos.slice(0, 3).join(' ')}" can expose or mint credentials and is blocked.`
    }
  }
  const summary = `gcloud ${pos.slice(0, 3).join(' ')}`
  const verb = (pos.at(-1) ?? '').toLowerCase()
  const secondLast = (pos.at(-2) ?? '').toLowerCase()
  if (
    joined === 'config list' ||
    joined === 'auth list' ||
    ['list', 'describe', 'get-iam-policy'].includes(verb) ||
    ['list', 'describe', 'get-iam-policy'].includes(secondLast)
  ) {
    return { kind: 'readonly', summary }
  }
  return { kind: 'mutating', summary }
}
