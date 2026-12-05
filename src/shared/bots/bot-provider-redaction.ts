const SECRET_PATTERNS: readonly RegExp[] = [
  /(?<![A-Za-z0-9_-])sk-ant-[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/g,
  /(?<![A-Za-z0-9_-])sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{12,}(?![A-Za-z0-9_-])/g,
  /(?<![A-Za-z0-9_-])(x-api-key\s*[:=]\s*)([^\s"',;]+)/gi,
  /(?<![A-Za-z0-9_-])(authorization\s*[:=]\s*bearer\s+)([^\s"',;]+)/gi,
  /(?<![A-Za-z0-9_-])(bearer\s+)([A-Za-z0-9._-]{16,})/gi
]

export type RedactProviderSecretsOptions = {
  /** Only for strictly provider-scoped errors where pattern scrubbing should still run without an active key list. */
  redactPatternsWithoutSecrets?: boolean
}

function normalizeActiveSecrets(secrets: readonly string[]): string[] {
  const active: string[] = []
  for (const secret of secrets) {
    const trimmed = secret.trim()
    if (trimmed.length > 0) {
      active.push(trimmed)
    }
  }
  return active
}

export function redactProviderSecrets(
  text: string,
  secrets: readonly string[] = [],
  options?: RedactProviderSecretsOptions
): string {
  const activeSecrets = normalizeActiveSecrets(secrets)
  if (activeSecrets.length === 0 && !options?.redactPatternsWithoutSecrets) {
    return text
  }
  let result = text
  for (const trimmed of activeSecrets) {
    result = result.split(trimmed).join('[REDACTED]')
  }
  for (const pattern of SECRET_PATTERNS) {
    result = result.replace(pattern, (...args: unknown[]) => {
      const full = typeof args[0] === 'string' ? args[0] : ''
      const prefix = typeof args[1] === 'string' && args.length > 3 ? args[1] : ''
      return prefix ? `${prefix}[REDACTED]` : full.length > 0 ? '[REDACTED]' : ''
    })
  }
  return result
}

const MAX_REDACTION_DEPTH = 16
const REDACTED_MAX_DEPTH_PLACEHOLDER = '[REDACTED:max-depth]'

/** Recursively redacts provider secrets and known API-key patterns from structured frame payloads. */
export function redactProviderSecretsDeep<T>(
  value: T,
  secrets: readonly string[] = [],
  options?: RedactProviderSecretsOptions
): T {
  const activeSecrets = normalizeActiveSecrets(secrets)
  if (activeSecrets.length === 0 && !options?.redactPatternsWithoutSecrets) {
    return value
  }
  const seen = new WeakSet<object>()
  const visit = (node: unknown, depth: number): unknown => {
    if (typeof node === 'string') {
      return redactProviderSecrets(node, activeSecrets, options)
    }
    if (typeof node !== 'object' || node === null) {
      return node
    }
    if (depth >= MAX_REDACTION_DEPTH) {
      return REDACTED_MAX_DEPTH_PLACEHOLDER
    }
    if (seen.has(node)) {
      return '[Circular]'
    }
    seen.add(node)
    if (Array.isArray(node)) {
      return node.map((item) => visit(item, depth + 1))
    }
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(node)) {
      out[key] = visit(entry, depth + 1)
    }
    return out
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: structure-preserving recursive string redaction returns the same runtime shape as input T.
  return visit(value, 0) as T
}
