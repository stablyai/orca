import {
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'
import { projectGroupIdFromRepoId } from '../folder-workspaces/folder-workspace-worktree'
import { parseWorkspaceKey } from '../workspace/identity/workspace-scope'
import {
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  claimItemIdentity,
  cloneWindowClaim,
  isBotWindowClaims,
  isTabWindowClaims,
  type ClaimItemIdentity,
  type GroupClaimReturnTo,
  type WindowClaim,
  type WindowOwnershipPayload,
  type WindowOwnershipView,
  type WindowWorkspaceRef
} from './window-claim-types'
import { cloneSplitSelection, parseSplitSelection } from './window-split-selection'

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseExactHostId(value: unknown): ExecutionHostId | null {
  if (typeof value !== 'string') {
    return null
  }
  const parsed = parseRoutableExecutionHostId(value)
  return parsed && parsed.id === value ? parsed.id : null
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function parseReturnTo(raw: unknown): GroupClaimReturnTo | null {
  if (
    !isPlainObject(raw) ||
    !isNonEmptyString(raw.groupId) ||
    (raw.beforeTabId !== null && !isNonEmptyString(raw.beforeTabId))
  ) {
    return null
  }
  return { groupId: raw.groupId, beforeTabId: raw.beforeTabId }
}

/** Parse one persisted claim strictly across project, workspace, group, and bot kinds. */
export function parseWindowClaim(raw: unknown): WindowClaim | null {
  if (!isPlainObject(raw)) {
    return null
  }
  const hostId = parseExactHostId(raw.hostId)
  if (!hostId) {
    return null
  }
  if (raw.kind === 'project') {
    if (!isNonEmptyString(raw.repoId) || projectGroupIdFromRepoId(raw.repoId) !== null) {
      return null
    }
    return { kind: 'project', hostId, repoId: raw.repoId }
  }
  if (raw.kind === 'workspace') {
    if (!isNonEmptyString(raw.workspaceKey)) {
      return null
    }
    if (raw.instanceId !== undefined && !isNonEmptyString(raw.instanceId)) {
      return null
    }
    return raw.instanceId !== undefined
      ? { kind: 'workspace', hostId, workspaceKey: raw.workspaceKey, instanceId: raw.instanceId }
      : { kind: 'workspace', hostId, workspaceKey: raw.workspaceKey }
  }
  if (raw.kind === 'group') {
    if (!isNonEmptyString(raw.workspaceKey) || !isNonEmptyString(raw.groupId)) {
      return null
    }
    const claim = {
      kind: 'group',
      hostId,
      workspaceKey: raw.workspaceKey,
      groupId: raw.groupId
    } as const
    if (raw.returnTo === undefined) {
      return claim
    }
    const returnTo = parseReturnTo(raw.returnTo)
    return returnTo ? { ...claim, returnTo } : null
  }
  if (raw.kind === 'bot') {
    if (
      !isNonEmptyString(raw.homeWorkspaceKey) ||
      parseWorkspaceKey(raw.homeWorkspaceKey)?.type !== 'folder' ||
      !isNonEmptyString(raw.botId)
    ) {
      return null
    }
    return {
      kind: 'bot',
      hostId,
      homeWorkspaceKey: raw.homeWorkspaceKey,
      botId: raw.botId
    }
  }
  return null
}

function parseWindowOwnershipView(raw: unknown): WindowOwnershipView | null {
  if (!isPlainObject(raw)) {
    return null
  }
  let activeWorkspace: WindowWorkspaceRef | null
  if (raw.activeWorkspace === null) {
    activeWorkspace = null
  } else if (isPlainObject(raw.activeWorkspace)) {
    const hostId = parseExactHostId(raw.activeWorkspace.hostId)
    if (!hostId || !isNonEmptyString(raw.activeWorkspace.workspaceKey)) {
      return null
    }
    activeWorkspace = { hostId, workspaceKey: raw.activeWorkspace.workspaceKey }
  } else {
    return null
  }
  if (raw.activeRepoId !== null && !isNonEmptyString(raw.activeRepoId)) {
    return null
  }
  if (raw.split === undefined) {
    return { activeWorkspace, activeRepoId: raw.activeRepoId }
  }
  const split = parseSplitSelection(raw.split)
  return split ? { activeWorkspace, activeRepoId: raw.activeRepoId, split } : null
}

export function encodeWindowOwnershipPayload(
  payload: WindowOwnershipPayload
): WindowOwnershipPayload {
  return {
    v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
    claims: payload.claims.map(cloneWindowClaim),
    view: {
      activeWorkspace: payload.view.activeWorkspace
        ? {
            hostId: payload.view.activeWorkspace.hostId,
            workspaceKey: payload.view.activeWorkspace.workspaceKey
          }
        : null,
      activeRepoId: payload.view.activeRepoId,
      ...(payload.view.split ? { split: cloneSplitSelection(payload.view.split) } : {})
    }
  }
}

/** Strict decoder: unknown version, malformed claim, empty claims, duplicate items, group claims mixed
 * with other kinds or spanning workspaces, or invalid bot claim shapes return null. */
export function decodeWindowOwnershipPayload(raw: unknown): WindowOwnershipPayload | null {
  if (!isPlainObject(raw) || raw.v !== WINDOW_OWNERSHIP_PAYLOAD_VERSION) {
    return null
  }
  if (!Array.isArray(raw.claims) || raw.claims.length === 0) {
    return null
  }
  const view = parseWindowOwnershipView(raw.view)
  if (!view) {
    return null
  }
  const claims: WindowClaim[] = []
  const seenItems = new Set<ClaimItemIdentity>()
  for (const rawClaim of raw.claims) {
    const parsed = parseWindowClaim(rawClaim)
    if (!parsed) {
      return null
    }
    const itemId = claimItemIdentity(parsed)
    if (seenItems.has(itemId)) {
      return null
    }
    seenItems.add(itemId)
    claims.push(parsed)
  }
  if (claims.some((claim) => claim.kind === 'group') && !isTabWindowClaims(claims)) {
    return null
  }
  if (claims.some((claim) => claim.kind === 'bot') && !isBotWindowClaims(claims)) {
    return null
  }
  return { v: WINDOW_OWNERSHIP_PAYLOAD_VERSION, claims, view }
}
