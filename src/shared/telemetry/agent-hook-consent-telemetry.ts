import {
  AGENT_HOOK_CONSENT_ACTIVE,
  isAgentHookConsentProfile,
  type AgentHookConsentGlobalSettings
} from '../agent-hook-listener/configuration/agent-hook-consent'
import { errnoCodeOrUnknown } from '../errors/errno-code'
import {
  AGENT_HOOK_CONSENT_MAX_DURATION_MS,
  type AgentHookConsentErrorReason,
  type AgentHookConsentHostKind,
  type AgentHookConsentTelemetryContext,
  type AgentHookInstallFailureTelemetryKind
} from './schemas/telemetry-agent-hook-consent-schemas'

const PERMISSION_ERRNOS = new Set(['EACCES', 'EPERM', 'EROFS'])
const DISCONNECTED_ERRNOS = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EPIPE',
  'ENOTCONN',
  'EHOSTUNREACH',
  'ENETUNREACH'
])
const UNSUPPORTED_ERRNOS = new Set(['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP'])
const UNAVAILABLE_ERRNOS = new Set(['EAGAIN', 'EBUSY', 'EMFILE', 'ENFILE', 'ENOMEM'])

export function agentHookConsentTelemetryContext(
  settings: AgentHookConsentGlobalSettings | null | undefined,
  hostKind: AgentHookConsentHostKind = 'local',
  active = AGENT_HOOK_CONSENT_ACTIVE
): AgentHookConsentTelemetryContext {
  return {
    agent_hook_consent_rollout_v1: 'unassigned',
    agent_hook_consent_active: isAgentHookConsentProfile(settings, active),
    host_kind: hostKind
  }
}

export function clampAgentHookTelemetryDurationMs(elapsedMs: number): number {
  return !Number.isFinite(elapsedMs) || elapsedMs <= 0
    ? 0
    : Math.min(AGENT_HOOK_CONSENT_MAX_DURATION_MS, Math.round(elapsedMs))
}

const isTimeoutError = (error: unknown): boolean =>
  error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')

const mapErrnoToConsentReason = (code: string): AgentHookConsentErrorReason =>
  PERMISSION_ERRNOS.has(code)
    ? 'permission'
    : code === 'ETIMEDOUT'
      ? 'timeout'
      : DISCONNECTED_ERRNOS.has(code)
        ? 'disconnected'
        : UNSUPPORTED_ERRNOS.has(code)
          ? 'unsupported'
          : UNAVAILABLE_ERRNOS.has(code)
            ? 'unavailable'
            : 'io'

export function classifyAgentHookConsentErrorReason(error: unknown): AgentHookConsentErrorReason {
  const code = errnoCodeOrUnknown(error)
  if (code !== 'unknown') {
    return mapErrnoToConsentReason(code)
  }
  return isTimeoutError(error)
    ? 'timeout'
    : error instanceof SyntaxError
      ? 'invalid_data'
      : 'unknown'
}

export function classifyAgentHookInstallFailureKind(
  error: unknown
): AgentHookInstallFailureTelemetryKind {
  const code = errnoCodeOrUnknown(error)
  if (code !== 'unknown') {
    return PERMISSION_ERRNOS.has(code) ? 'permission' : code === 'ETIMEDOUT' ? 'timeout' : 'io'
  }
  return error instanceof SyntaxError ? 'parse' : isTimeoutError(error) ? 'timeout' : 'unknown'
}

export function isKnownStoredAgentHookAdmission(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const version = Reflect.get(value, 'version')
  const state = Reflect.get(value, 'state')
  return (
    (version === 2 && state === 'new') ||
    (version === 1 && (state === 'candidate' || state === 'new'))
  )
}
