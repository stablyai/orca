import { parseExecutionHostId, type ExecutionHostId } from '../execution-host/execution-host'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '../worktree/host-qualified-identity'
import type { OutboundWebhookFilters } from './outbound-webhook-types'

const WT2_FILTER_RE = /^wt2:([^:]+):([^:]+)$/
const SAFE_WT2_PART_RE = /^[A-Za-z0-9._~%-]+$/
export const SAFE_OUTBOUND_FOLDER_KEY_RE = /^folder:[^/\\\s|]+$/

function isExactExecutionHostId(value: string): value is ExecutionHostId {
  const parsed = parseExecutionHostId(value)
  return parsed !== null && parsed.id === value
}

/** Strictly parses `wt2:<encodedHost>:<encodedInstance>`, verifying a valid execution host and non-empty instance. */
export function parseValidWt2Identity(
  identity: string
): { host: ExecutionHostId; instance: string } | null {
  const match = WT2_FILTER_RE.exec(identity)
  if (!match || !SAFE_WT2_PART_RE.test(match[1]) || !SAFE_WT2_PART_RE.test(match[2])) {
    return null
  }
  try {
    const host = decodeURIComponent(match[1])
    const instance = decodeURIComponent(match[2])
    if (!host || !instance || !isExactExecutionHostId(host)) {
      return null
    }
    return { host, instance }
  } catch {
    return null
  }
}

/** Single idempotent parser returning either a validated canonical filter object or an explicit error message. */
export function parseOutboundWebhookFilters(
  filters: OutboundWebhookFilters | undefined
): { ok: true; filters: OutboundWebhookFilters } | { ok: false; message: string } {
  if (!filters) {
    return { ok: true, filters: {} }
  }
  let executionHostId = filters.executionHostId
  if (executionHostId !== undefined && !isExactExecutionHostId(executionHostId)) {
    return {
      ok: false,
      message: 'filters.executionHostId must be local, ssh:<id>, or runtime:<id>'
    }
  }
  let workspaceId = filters.workspaceId
  if (workspaceId !== undefined) {
    if (workspaceId.startsWith('|')) {
      return {
        ok: false,
        message: 'filters.workspaceId must not start with an empty host prefix'
      }
    }
    if (workspaceId.includes('|')) {
      const rawHostPrefix = workspaceId.slice(0, workspaceId.indexOf('|'))
      if (!isExactExecutionHostId(rawHostPrefix) || !isWorktreeHostIdentity(workspaceId)) {
        return {
          ok: false,
          message: 'filters.workspaceId has an invalid host-qualified folder format'
        }
      }
      const host = getExecutionHostIdFromWorktreeHostIdentity(workspaceId)
      const inner = getWorktreeIdFromHostIdentity(workspaceId)
      // Host-qualified workspace filters must wrap a single canonical folder:<id> without nested prefixes.
      if (!host || !SAFE_OUTBOUND_FOLDER_KEY_RE.test(inner)) {
        return {
          ok: false,
          message:
            'Host-qualified filters.workspaceId must use <executionHostId>|folder:<id> format'
        }
      }
      if (executionHostId && executionHostId !== host) {
        return {
          ok: false,
          message: 'filters.executionHostId conflicts with the host embedded in filters.workspaceId'
        }
      }
      executionHostId = host
      workspaceId = inner
    } else if (workspaceId.startsWith('wt2:')) {
      const parsedWt2 = parseValidWt2Identity(workspaceId)
      if (!parsedWt2) {
        return {
          ok: false,
          message: 'filters.workspaceId has an invalid wt2:<host>:<instance> format'
        }
      }
      if (executionHostId && executionHostId !== parsedWt2.host) {
        return {
          ok: false,
          message: 'filters.executionHostId conflicts with the host embedded in filters.workspaceId'
        }
      }
    } else if (
      workspaceId.startsWith('folder:') &&
      !SAFE_OUTBOUND_FOLDER_KEY_RE.test(workspaceId)
    ) {
      return {
        ok: false,
        message: 'filters.workspaceId folder key must use canonical folder:<id> format'
      }
    }
  }
  return {
    ok: true,
    filters: {
      ...(executionHostId ? { executionHostId } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      ...(filters.sessionId ? { sessionId: filters.sessionId } : {}),
      ...(filters.dispatchId ? { dispatchId: filters.dispatchId } : {}),
      ...(filters.agent ? { agent: filters.agent } : {})
    }
  }
}

/** Validates filter combinations shared across RPC schemas and persisted store records. */
export function validateOutboundWebhookFilters(
  filters: OutboundWebhookFilters | undefined
): string | null {
  const parsed = parseOutboundWebhookFilters(filters)
  return parsed.ok ? null : parsed.message
}

/** Idempotent filter normalization shared across storage, matching, equivalence and fingerprinting. */
export function normalizeOutboundWebhookFilters(
  filters: OutboundWebhookFilters | undefined
): OutboundWebhookFilters {
  const parsed = parseOutboundWebhookFilters(filters)
  if (parsed.ok) {
    return parsed.filters
  }
  return {
    ...(filters?.executionHostId ? { executionHostId: filters.executionHostId } : {}),
    ...(filters?.workspaceId ? { workspaceId: filters.workspaceId } : {}),
    ...(filters?.sessionId ? { sessionId: filters.sessionId } : {}),
    ...(filters?.dispatchId ? { dispatchId: filters.dispatchId } : {}),
    ...(filters?.agent ? { agent: filters.agent } : {})
  }
}

export function sameNormalizedWebhookFilters(
  left: OutboundWebhookFilters | undefined,
  right: OutboundWebhookFilters | undefined
): boolean {
  const a = normalizeOutboundWebhookFilters(left)
  const b = normalizeOutboundWebhookFilters(right)
  return (
    a.executionHostId === b.executionHostId &&
    a.workspaceId === b.workspaceId &&
    a.sessionId === b.sessionId &&
    a.dispatchId === b.dispatchId &&
    a.agent === b.agent
  )
}
