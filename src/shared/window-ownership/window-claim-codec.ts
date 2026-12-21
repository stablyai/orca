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
  isFloatingTerminalWindowClaim,
  isNonFloatingWindowClaim,
  isSidebarWindowClaims,
  isTabWindowClaims,
  type ClaimItemIdentity,
  type GroupClaimReturnTo,
  type PersistedMixedWindowClaim,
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

function isMixedSidebarClaims(claims: readonly WindowClaim[]): boolean {
  return (
    isSidebarWindowClaims(claims) &&
    claims.some((claim) => claim.kind === 'bot') &&
    claims.some((claim) => claim.kind === 'workspace' && !isFloatingTerminalWindowClaim(claim))
  )
}

function isProjectOnlyWindowClaims(claims: readonly WindowClaim[]): boolean {
  return (
    claims[0]?.kind === 'project' &&
    claims.slice(1).every((claim) => isFloatingTerminalWindowClaim(claim))
  )
}

function parseMixedClaimsEntries(
  raw: unknown,
  seenItems: Set<ClaimItemIdentity>
): readonly PersistedMixedWindowClaim[] | null {
  if (raw === undefined) {
    return []
  }
  if (!Array.isArray(raw)) {
    return null
  }
  const entries: PersistedMixedWindowClaim[] = []
  for (const item of raw) {
    if (
      !isPlainObject(item) ||
      typeof item.index !== 'number' ||
      !Number.isInteger(item.index) ||
      item.index <= 0
    ) {
      return null
    }
    const index = item.index
    const parsed = parseWindowClaim(item.claim)
    if (
      !parsed ||
      (parsed.kind !== 'bot' &&
        (parsed.kind !== 'workspace' || isFloatingTerminalWindowClaim(parsed)))
    ) {
      return null
    }
    const itemId = claimItemIdentity(parsed)
    if (seenItems.has(itemId)) {
      return null
    }
    seenItems.add(itemId)
    entries.push({ index, claim: parsed })
  }
  return entries
}

function mergeEncodedClaims(
  primaryClaims: readonly WindowClaim[],
  mixedClaims: readonly PersistedMixedWindowClaim[]
): WindowClaim[] | null {
  if (mixedClaims.length === 0) {
    return [...primaryClaims]
  }
  const total = primaryClaims.length + mixedClaims.length
  const slots = Array.from<WindowClaim | undefined>({ length: total })
  for (const entry of mixedClaims) {
    if (entry.index >= total || slots[entry.index] !== undefined) {
      return null
    }
    slots[entry.index] = entry.claim
  }
  let cursor = 0
  for (const claim of primaryClaims) {
    while (cursor < total && slots[cursor] !== undefined) {
      cursor += 1
    }
    if (cursor >= total) {
      return null
    }
    slots[cursor] = claim
    cursor += 1
  }
  const merged: WindowClaim[] = []
  for (const slot of slots) {
    if (!slot) {
      return null
    }
    merged.push(slot)
  }
  return merged
}

export function encodeWindowOwnershipPayload(
  payload: WindowOwnershipPayload
): WindowOwnershipPayload {
  const { activeWorkspace, activeRepoId, split } = payload.view
  const clonedView: WindowOwnershipView = {
    activeWorkspace: activeWorkspace
      ? { hostId: activeWorkspace.hostId, workspaceKey: activeWorkspace.workspaceKey }
      : null,
    activeRepoId,
    ...(split ? { split: cloneSplitSelection(split) } : {})
  }
  const clonedClaims = payload.claims.map(cloneWindowClaim)
  if (!isMixedSidebarClaims(clonedClaims)) {
    return {
      v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
      claims: clonedClaims,
      view: clonedView
    }
  }
  // Keep `claims` homogeneous on disk so an older release still restores the window with its primary-kind claims.
  const primaryKind = clonedClaims[0].kind
  const primaryClaims: WindowClaim[] = []
  const mixedClaims: PersistedMixedWindowClaim[] = []
  for (let index = 0; index < clonedClaims.length; index += 1) {
    const claim = clonedClaims[index]
    if (claim.kind === primaryKind || isFloatingTerminalWindowClaim(claim)) {
      primaryClaims.push(claim)
    } else if (claim.kind === 'bot' || claim.kind === 'workspace') {
      mixedClaims.push({ index, claim })
    }
  }
  return {
    v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
    claims: primaryClaims,
    ...(mixedClaims.length > 0 ? { mixedClaims } : {}),
    view: clonedView
  }
}

/** Strict decoder: unknown version, malformed claim, empty claims, duplicate items, group claims mixed
 * with other kinds or spanning workspaces, or project claims mixed with other non-floating kinds return null. */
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
  const primaryClaims: WindowClaim[] = []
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
    primaryClaims.push(parsed)
  }
  const mixedEntries = parseMixedClaimsEntries(raw.mixedClaims, seenItems)
  if (!mixedEntries) {
    return null
  }
  const claims = mergeEncodedClaims(primaryClaims, mixedEntries)
  if (!claims) {
    return null
  }
  if (claims.some((claim) => claim.kind === 'group') && !isTabWindowClaims(claims)) {
    return null
  }
  if (claims.some((claim) => claim.kind === 'project') && !isProjectOnlyWindowClaims(claims)) {
    return null
  }
  if (
    !isTabWindowClaims(claims) &&
    !isProjectOnlyWindowClaims(claims) &&
    !claims.some(isNonFloatingWindowClaim)
  ) {
    return null
  }
  return { v: WINDOW_OWNERSHIP_PAYLOAD_VERSION, claims, view }
}
