import type { CliVaultCustomConfig, CliVaultProviderId } from './cli-vault-types'
import {
  classifyDockerCommand,
  classifyEasCommand,
  classifyFlyCommand,
  classifyKubectlCommand,
  classifySupabaseCommand,
  classifyVercelCommand,
  classifyCustomCliCommand
} from './cli-vault-policy-cloud'
import {
  classifyAwsCommand,
  classifyGcloudCommand,
  classifyGhCommand
} from './cli-vault-policy-rules'
import {
  classifySentryCommand,
  classifyStripeCommand,
  classifyTwilioCommand
} from './cli-vault-policy-saas'

export type CliCommandClassification =
  | { kind: 'denied'; reason: string }
  | { kind: 'readonly'; summary: string }
  | { kind: 'mutating'; summary: string }

/**
 * Flags that expose raw Authorization headers, tokens, or decrypted secret values across CLIs.
 * Blocked unconditionally so an agent cannot trick a CLI into printing its own credentials.
 */
const UNIVERSAL_EXFIL_FLAGS = new Set([
  '--debug',
  '--log-http',
  '--show-token',
  '--with-decryption',
  '--print-access-token',
  '--print-identity-token'
])

const UNIVERSAL_EXFIL_PREFIXES = [
  '--log-level=debug',
  '--log-level=trace',
  '--verbosity=debug',
  '--verbosity=trace'
]

function hasUniversalExfilFlag(args: readonly string[]): string | null {
  for (let i = 0; i < args.length; i += 1) {
    const raw = args[i] ?? ''
    const lower = raw.trim().toLowerCase()
    if (UNIVERSAL_EXFIL_FLAGS.has(lower)) {
      return `Flag ${raw} can print raw credentials or decrypted secrets and is blocked.`
    }
    if (UNIVERSAL_EXFIL_PREFIXES.includes(lower)) {
      return `Flag ${raw} enables verbose HTTP/auth logging and is blocked.`
    }
    const next = (args[i + 1] ?? '').trim().toLowerCase()
    if (
      (lower === '-l' || lower === '--log-level' || lower === '--verbosity') &&
      (next === 'debug' || next === 'trace')
    ) {
      return `Verbose debug logging (${raw} ${args[i + 1]}) can expose auth headers and is blocked.`
    }
  }
  return null
}

export function classifyCliCommand(
  provider: CliVaultProviderId,
  args: readonly string[],
  customConfig?: CliVaultCustomConfig
): CliCommandClassification {
  if (args.length === 0) {
    return { kind: 'denied', reason: 'Command arguments are required.' }
  }
  const exfilFlag = hasUniversalExfilFlag(args)
  if (exfilFlag) {
    return { kind: 'denied', reason: exfilFlag }
  }
  switch (provider) {
    case 'aws':
      return classifyAwsCommand(args)
    case 'gh':
      return classifyGhCommand(args)
    case 'gcloud':
      return classifyGcloudCommand(args)
    case 'sentry':
      return classifySentryCommand(args)
    case 'twilio':
      return classifyTwilioCommand(args)
    case 'stripe':
      return classifyStripeCommand(args)
    case 'eas':
      return classifyEasCommand(args)
    case 'vercel':
      return classifyVercelCommand(args)
    case 'fly':
      return classifyFlyCommand(args)
    case 'supabase':
      return classifySupabaseCommand(args)
    case 'kubectl':
      return classifyKubectlCommand(args)
    case 'docker':
      return classifyDockerCommand(args)
    case 'custom':
      return classifyCustomCliCommand(args, customConfig)
  }
}

/** Escapes control characters so an approval prompt shows every newline or escape unambiguously. */
export function escapeForApprovalDisplay(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code === 0x5c) {
      out += '\\\\'
    } else if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      out += `\\u${code.toString(16).padStart(4, '0')}`
    } else {
      out += value[i]
    }
  }
  return out
}

function formatApprovalToken(value: string): string {
  const escaped = escapeForApprovalDisplay(value)
  if (escaped.length === 0) {
    return '""'
  }
  if (/[\s"'`$|&;<>()\\]/.test(escaped)) {
    return `"${escaped.replaceAll('"', '\\"')}"`
  }
  return escaped
}

export function formatCliCommandForApproval(binary: string, args: readonly string[]): string {
  return [binary, ...args].map(formatApprovalToken).join(' ')
}
