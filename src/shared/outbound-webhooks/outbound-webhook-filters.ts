import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '../worktree/host-qualified-identity'
import type { OutboundWebhookFilters } from './outbound-webhook-types'

const WT2_FILTER_RE = /^wt2:([^:]+):([^:]+)$/
const SAFE_WT2_PART_RE = /^[A-Za-z0-9._~%-]+$/

function parseEmbeddedWorkspaceHost(
  workspaceId: string
):
  | { valid: true; host?: string; normalizedWorkspaceId: string }
  | { valid: false; message: string } {
  if (workspaceId.startsWith('|')) {
    return { valid: false, message: 'filters.workspaceId must not start with an empty host prefix' }
  }
  if (workspaceId.startsWith('wt2:')) {
    const match = WT2_FILTER_RE.exec(workspaceId)
    if (!match || !SAFE_WT2_PART_RE.test(match[1]) || !SAFE_WT2_PART_RE.test(match[2])) {
      return {
        valid: false,
        message: 'filters.workspaceId has an invalid wt2:<host>:<instance> format'
      }
    }
    try {
      const host = decodeURIComponent(match[1])
      const instance = decodeURIComponent(match[2])
      if (!host || !instance) {
        return {
          valid: false,
          message: 'filters.workspaceId wt2 host and instance must be non-empty'
        }
      }
      return { valid: true, host, normalizedWorkspaceId: workspaceId }
    } catch {
      return { valid: false, message: 'filters.workspaceId contains malformed percent-encoding' }
    }
  }
  if (isWorktreeHostIdentity(workspaceId)) {
    const host = getExecutionHostIdFromWorktreeHostIdentity(workspaceId)
    const inner = getWorktreeIdFromHostIdentity(workspaceId)
    if (!host || !inner) {
      return { valid: false, message: 'filters.workspaceId has an invalid host-qualified format' }
    }
    return { valid: true, host, normalizedWorkspaceId: inner }
  }
  return { valid: true, normalizedWorkspaceId: workspaceId }
}

/** Validates filter combinations shared across RPC schemas and persisted store records. */
export function validateOutboundWebhookFilters(
  filters: OutboundWebhookFilters | undefined
): string | null {
  if (!filters || !filters.workspaceId) {
    return null
  }
  const parsed = parseEmbeddedWorkspaceHost(filters.workspaceId)
  if (!parsed.valid) {
    return parsed.message
  }
  if (filters.executionHostId && parsed.host && parsed.host !== filters.executionHostId) {
    return 'filters.executionHostId conflicts with the host embedded in filters.workspaceId'
  }
  return null
}

/** Normalizes equivalent host-qualified folder filters (`local|folder:box` === `{ executionHostId: 'local', workspaceId: 'folder:box' }`). */
export function normalizeOutboundWebhookFilters(
  filters: OutboundWebhookFilters | undefined
): OutboundWebhookFilters {
  if (!filters) {
    return {}
  }
  let executionHostId = filters.executionHostId
  let workspaceId = filters.workspaceId
  if (workspaceId && isWorktreeHostIdentity(workspaceId)) {
    const host = getExecutionHostIdFromWorktreeHostIdentity(workspaceId)
    const inner = getWorktreeIdFromHostIdentity(workspaceId)
    if (host && inner) {
      executionHostId ??= host
      workspaceId = inner
    }
  }
  return {
    ...(executionHostId ? { executionHostId } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(filters.sessionId ? { sessionId: filters.sessionId } : {}),
    ...(filters.dispatchId ? { dispatchId: filters.dispatchId } : {}),
    ...(filters.agent ? { agent: filters.agent } : {})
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
