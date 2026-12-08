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

const GCLOUD_READONLY_VERBS_BY_GROUP: Readonly<Record<string, readonly string[]>> = {
  '': ['info', 'version'],
  auth: ['list'],
  config: ['list', 'get', 'get-value'],
  projects: ['list', 'describe', 'get-iam-policy'],
  organizations: ['list', 'describe', 'get-iam-policy'],
  folders: ['list', 'describe', 'get-iam-policy'],
  services: ['list', 'describe'],
  logging: ['read'],
  'logging logs': ['list'],
  storage: ['ls'],
  'storage buckets': ['list', 'describe', 'get-iam-policy'],
  secrets: ['list', 'describe', 'get-iam-policy'],
  'secrets versions': ['list', 'describe'],
  'iam service-accounts': ['list', 'describe', 'get-iam-policy'],
  'iam roles': ['list', 'describe'],
  'compute instances': ['list', 'describe', 'get-iam-policy'],
  'compute zones': ['list', 'describe'],
  'compute regions': ['list', 'describe'],
  'compute disks': ['list', 'describe'],
  'compute networks': ['list', 'describe'],
  'compute firewall-rules': ['list', 'describe'],
  'compute addresses': ['list', 'describe'],
  'compute forwarding-rules': ['list', 'describe'],
  'compute backend-services': ['list', 'describe'],
  'container clusters': ['list', 'describe'],
  'container node-pools': ['list', 'describe'],
  'run services': ['list', 'describe', 'get-iam-policy'],
  'run revisions': ['list', 'describe'],
  'run jobs': ['list', 'describe'],
  'sql instances': ['list', 'describe'],
  'sql databases': ['list', 'describe'],
  functions: ['list', 'describe', 'get-iam-policy'],
  'pubsub topics': ['list', 'describe'],
  'pubsub subscriptions': ['list', 'describe'],
  'dns managed-zones': ['list', 'describe'],
  'dns record-sets': ['list'],
  'artifacts repositories': ['list', 'describe'],
  'artifacts docker images': ['list'],
  builds: ['list', 'describe'],
  'scheduler jobs': ['list', 'describe'],
  'tasks queues': ['list', 'describe'],
  'billing accounts': ['list', 'describe'],
  'billing projects': ['describe']
}

function isGcloudReadonlyCommand(cmdPos: readonly string[]): boolean {
  for (let verbIdx = Math.min(3, cmdPos.length - 1); verbIdx >= 0; verbIdx -= 1) {
    const group = cmdPos.slice(0, verbIdx).join(' ')
    const verb = cmdPos[verbIdx] ?? ''
    if (GCLOUD_READONLY_VERBS_BY_GROUP[group]?.includes(verb)) {
      return true
    }
  }
  return false
}

export function classifyGcloudCommand(args: readonly string[]): CliCommandClassification {
  if (args.some((arg) => normalizeFlag(arg).startsWith('--impersonate-service-account'))) {
    return {
      kind: 'denied',
      reason: 'Service account impersonation is blocked through the CLI vault.'
    }
  }
  const pos = positionalTokens(args, GCLOUD_VALUE_FLAGS)
  const lowerPos = pos.map((t) => t.toLowerCase())
  const cmdPos = lowerPos[0] === 'alpha' || lowerPos[0] === 'beta' ? lowerPos.slice(1) : lowerPos
  const joined = cmdPos.join(' ')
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
  if (isGcloudReadonlyCommand(cmdPos)) {
    return { kind: 'readonly', summary }
  }
  return { kind: 'mutating', summary }
}
