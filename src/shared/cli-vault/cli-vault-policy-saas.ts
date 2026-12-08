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

const SENTRY_VALUE_FLAGS = new Set([
  '--org',
  '--project',
  '--period',
  '-t',
  '--limit',
  '-n',
  '--query',
  '-q',
  '--fields'
])

export function classifySentryCommand(args: readonly string[]): CliCommandClassification {
  const pos = positionalTokens(args, SENTRY_VALUE_FLAGS)
  const cmd = (pos[0] ?? '').toLowerCase()
  const sub = (pos[1] ?? '').toLowerCase()
  if (!cmd) {
    return { kind: 'denied', reason: 'Sentry CLI command must name a subcommand.' }
  }
  if (cmd === 'auth' && ['token', 'login', 'logout', 'refresh'].includes(sub)) {
    return {
      kind: 'denied',
      reason: `Sentry CLI command "sentry auth ${sub}" is blocked to protect tokens.`
    }
  }
  const summary = `sentry ${cmd}${sub ? ` ${sub}` : ''}`
  if ((cmd === 'auth' && (sub === 'status' || sub === 'whoami')) || cmd === 'schema') {
    return { kind: 'readonly', summary }
  }
  if (
    [
      'org',
      'project',
      'issue',
      'event',
      'trace',
      'span',
      'log',
      'release',
      'replay',
      'dashboard',
      'repo',
      'team',
      'explore'
    ].includes(cmd) &&
    ['list', 'view', 'events'].includes(sub)
  ) {
    return { kind: 'readonly', summary }
  }
  if (cmd === 'api') {
    const hasWrite = args.some((arg, idx) => {
      const lower = normalizeFlag(arg)
      if (lower === '--data' || lower === '-d') {
        return true
      }
      if (lower === '--method' || lower === '-x') {
        const method = (args[idx + 1] ?? '').toUpperCase()
        return method !== 'GET' && method !== 'HEAD'
      }
      if (lower.startsWith('--method=')) {
        const method = lower.slice('--method='.length).toUpperCase()
        return method !== 'GET' && method !== 'HEAD'
      }
      return false
    })
    return hasWrite ? { kind: 'mutating', summary } : { kind: 'readonly', summary }
  }
  return { kind: 'mutating', summary }
}

const TWILIO_VALUE_FLAGS = new Set([
  '-p',
  '--profile',
  '-o',
  '--output',
  '--properties',
  '--limit',
  '--log-level',
  '-l'
])

export function classifyTwilioCommand(args: readonly string[]): CliCommandClassification {
  const pos = positionalTokens(args, TWILIO_VALUE_FLAGS)
  const topic = (pos[0] ?? '').toLowerCase()
  if (!topic) {
    return { kind: 'denied', reason: 'Twilio CLI command must name a topic.' }
  }
  if (
    topic === 'login' ||
    topic.startsWith('profiles:') ||
    topic.startsWith('config:') ||
    topic.startsWith('plugins:') ||
    topic === 'api:core:keys:create' ||
    topic === 'api:core:signing-keys:create'
  ) {
    return {
      kind: 'denied',
      reason: `Twilio CLI command "${topic}" is blocked to protect credentials and profile configuration.`
    }
  }
  const summary = `twilio ${topic}`
  if (
    topic === 'debugger:logs:list' ||
    topic === 'phone-numbers:list' ||
    (topic.startsWith('api:') && (topic.endsWith(':list') || topic.endsWith(':fetch')))
  ) {
    return { kind: 'readonly', summary }
  }
  return { kind: 'mutating', summary }
}

const STRIPE_VALUE_FLAGS = new Set(['-p', '--project-name', '--limit', '--starting-after'])

export function classifyStripeCommand(args: readonly string[]): CliCommandClassification {
  const pos = positionalTokens(args, STRIPE_VALUE_FLAGS)
  const cmd = (pos[0] ?? '').toLowerCase()
  const sub = (pos[1] ?? '').toLowerCase()
  if (!cmd) {
    return { kind: 'denied', reason: 'Stripe CLI command must name a subcommand.' }
  }
  if (cmd === 'config' || cmd === 'login' || cmd === 'logout') {
    return {
      kind: 'denied',
      reason: `Stripe CLI command "stripe ${cmd}" can print or mutate API keys and is blocked.`
    }
  }
  const summary = `stripe ${cmd}${sub ? ` ${sub}` : ''}`
  if (
    (cmd === 'logs' && sub === 'tail') ||
    ['list', 'retrieve'].includes(sub) ||
    (cmd === 'get' && pos.length >= 2)
  ) {
    return { kind: 'readonly', summary }
  }
  return { kind: 'mutating', summary }
}
