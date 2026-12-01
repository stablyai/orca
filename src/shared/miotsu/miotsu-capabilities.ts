import type { SaelixConnectCapability } from '../saelix-connect/discovery-manifest'
import type {
  MiotsuCapabilityDecision,
  MiotsuRefusedCapability,
  MiotsuScopeDecision
} from './miotsu-connection-types'

/** `profiles/planning-v1/05-security.md` section 1: the exact v1 scope set. REQ-114. */
export const MIOTSU_V1_SCOPES = [
  'project:read',
  'issue:read',
  'comment:read',
  'agent-context:read',
  'issue:create',
  'issue:transition',
  'comment:create',
  'pull-request:link',
  'audit:read'
] as const

export type MiotsuV1Scope = (typeof MIOTSU_V1_SCOPES)[number]

const V1_SCOPE_SET: ReadonlySet<string> = new Set(MIOTSU_V1_SCOPES)

export function isMiotsuV1Scope(value: string): value is MiotsuV1Scope {
  return V1_SCOPE_SET.has(value)
}

/** Scopes outside the v1 set are refused, never requested. */
export function selectMiotsuV1Scopes(scopes?: readonly string[]): MiotsuScopeDecision {
  if (scopes === undefined) {
    return { accepted: MIOTSU_V1_SCOPES, refused: [] }
  }
  const accepted: string[] = []
  const refused: string[] = []
  for (const scope of scopes) {
    if (isMiotsuV1Scope(scope)) {
      accepted.push(scope)
    } else {
      refused.push(scope)
    }
  }
  return { accepted, refused }
}

/**
 * Capabilities this consumer can actually use. `mcp.tools` is absent because v1 runs on REST;
 * advertising it must not break discovery, but it is not an enabled Kairo feature.
 */
export const MIOTSU_IMPLEMENTED_CAPABILITIES: Readonly<Record<string, number>> = {
  'tokens.revoke': 1,
  'projects.read': 1,
  'issues.read': 1,
  'issues.list': 1,
  'comments.read': 1,
  'agentContext.read': 1,
  'issues.create': 1,
  'issues.transition': 1,
  'comments.create': 1,
  'pullRequests.link': 1,
  'issues.search': 1,
  'attachments.read': 1,
  'audit.read': 1,
  'sync.revisions': 1
}

/** `profiles/planning-v1/02-capabilities.md` section 2: advertised is not usable with a v1 token. */
export const MIOTSU_DEFERRED_CAPABILITIES: ReadonlySet<string> = new Set([
  'issues.update',
  'issues.move',
  'issues.archive',
  'issues.links',
  'attachments.write',
  'webhooks.manage'
])

/**
 * Unknown, newer-version and deferred capabilities are refused for enablement, not treated as a
 * connection failure. The consumer never infers a capability from a profile or the absence of an
 * error. REQ-015, REQ-018 and REQ-115.
 */
export function evaluateMiotsuCapabilities(
  capabilities: readonly SaelixConnectCapability[],
  implemented: Readonly<Record<string, number>> = MIOTSU_IMPLEMENTED_CAPABILITIES
): MiotsuCapabilityDecision {
  const enabled: { name: string; version: number }[] = []
  const refused: MiotsuRefusedCapability[] = []
  for (const capability of capabilities) {
    if (MIOTSU_DEFERRED_CAPABILITIES.has(capability.name)) {
      refused.push({ name: capability.name, version: capability.version, reason: 'deferred' })
      continue
    }
    const implementedVersion = implemented[capability.name]
    if (implementedVersion === undefined) {
      refused.push({
        name: capability.name,
        version: capability.version,
        reason: 'not_implemented'
      })
      continue
    }
    if (implementedVersion !== capability.version) {
      refused.push({
        name: capability.name,
        version: capability.version,
        reason: 'version_not_implemented'
      })
      continue
    }
    enabled.push({ name: capability.name, version: capability.version })
  }
  return { enabled, refused }
}
