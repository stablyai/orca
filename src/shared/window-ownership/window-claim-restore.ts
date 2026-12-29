import { parseExecutionHostId } from '../execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../workspace/identity/floating-workspace-id'
import { parseWorkspaceKey } from '../workspace/identity/workspace-scope'
import { splitWorktreeId } from '../worktree/id'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  decodeWindowOwnershipPayload,
  isFloatingTerminalWindowClaim,
  isNonFloatingWindowClaim,
  isSidebarWindowClaims,
  projectIdentityOf,
  workspaceIdentityOf,
  type ClaimItemIdentity,
  type ProjectIdentity,
  type WindowClaim,
  type WindowClaims,
  type WindowOwnershipPayload,
  type WorkspaceIdentity
} from './window-claims'
import { promoteNonFloatingPrimary } from './window-claim-mutations'
import { localWorkspaceIdRemap, remapWindowPayload } from './window-claim-workspace-migration'

export type RestorableWindowKind = 'main' | 'project' | 'bot' | 'workspace' | 'tab'

/** Structural subset of PersistedWindowRecord so restore pruning stays Electron-free. */
export type PersistedOwnershipWindowRecord = {
  readonly windowKey: string
  readonly kind: RestorableWindowKind
  readonly parentWindowKey?: string
  readonly payload?: unknown
}

export type RestoreCatalogSnapshot = {
  readonly registeredProjects: ReadonlySet<ProjectIdentity>
  readonly existingFolderWorkspaces: ReadonlySet<WorkspaceIdentity>
  readonly knownInstanceIdByWorkspace?: ReadonlyMap<WorkspaceIdentity, string>
  readonly archivedWorkspaces?: ReadonlySet<WorkspaceIdentity>
  /** Known local bots keyed by home identity -> botId; if omitted, home folder existence alone decides. */
  readonly existingBotIdsByHome?: ReadonlyMap<WorkspaceIdentity, string>
  /** Local bot-group home folder identities known from store when the group DB is not open yet at restore. */
  readonly existingBotGroupHomes?: ReadonlySet<WorkspaceIdentity>
  /** Retired local workspace keys mapped via worktreeMeta.priorWorktreeIds to their migrated workspace key. */
  readonly migratedLocalWorktreeIds?: ReadonlyMap<string, string>
  /** True when Bots is turned off; drops every bot claim on restore. */
  readonly botsDisabled?: boolean
}

export type RestoredWindowClaimRecord = {
  readonly windowKey: string
  readonly kind: 'project' | 'bot' | 'workspace' | 'tab'
  readonly parentWindowKey?: string
  readonly payload: WindowOwnershipPayload
}

export type PrunedRestoreClaimsResult = {
  /** Restorable secondary windows, ordered parents first: project, bot, workspace, then tab windows. */
  readonly restorable: readonly RestoredWindowClaimRecord[]
  /** Claims table ready to reserve initial applied owners before the first layout snapshot. */
  readonly windowClaims: readonly WindowClaims[]
  readonly prunedWindowKeys: readonly string[]
}

function ownedByPairedHost(hostId: string): boolean {
  return parseExecutionHostId(hostId)?.kind === 'runtime'
}

/** Two-phase restore validity matching invalid-workspace-layout-purge: only an unregistered repo or contradicted instance proves a claim dead at load.
 * A group claim is restorable when its workspace would be; whether its group still exists is judged once the layout is read. */
export function isWindowClaimRestorable(
  claim: WindowClaim,
  catalog: RestoreCatalogSnapshot
): boolean {
  if (claim.kind === 'group') {
    return isWindowClaimRestorable(
      { kind: 'workspace', hostId: claim.hostId, workspaceKey: claim.workspaceKey },
      catalog
    )
  }
  if (claim.kind === 'project') {
    return (
      ownedByPairedHost(claim.hostId) ||
      catalog.registeredProjects.has(projectIdentityOf(claim.hostId, claim.repoId))
    )
  }
  if (claim.kind === 'bot') {
    if (catalog.botsDisabled) {
      return false
    }
    const homeIdentity = workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey)
    if (catalog.archivedWorkspaces?.has(homeIdentity)) {
      return false
    }
    if (ownedByPairedHost(claim.hostId)) {
      return true
    }
    if (
      parseWorkspaceKey(claim.homeWorkspaceKey)?.type !== 'folder' ||
      !catalog.existingFolderWorkspaces.has(homeIdentity)
    ) {
      return false
    }
    if (catalog.existingBotIdsByHome !== undefined) {
      const knownBotId = catalog.existingBotIdsByHome.get(homeIdentity)
      if (knownBotId !== undefined) {
        return knownBotId === claim.botId
      }
      return catalog.existingBotGroupHomes?.has(homeIdentity) === true
    }
    return true
  }

  const wsIdentity = workspaceIdentityOf(claim.hostId, claim.workspaceKey)
  if (catalog.archivedWorkspaces?.has(wsIdentity)) {
    return false
  }
  const knownInstanceId = catalog.knownInstanceIdByWorkspace?.get(wsIdentity)
  if (
    claim.instanceId !== undefined &&
    knownInstanceId !== undefined &&
    claim.instanceId !== knownInstanceId
  ) {
    return false
  }

  // Floating terminal ownership ("last window that opened it") never survives close/restore.
  if (
    isFloatingTerminalWindowClaim(claim) ||
    claim.workspaceKey === FLOATING_TERMINAL_WORKTREE_ID
  ) {
    return false
  }
  if (ownedByPairedHost(claim.hostId)) {
    return true
  }
  if (parseWorkspaceKey(claim.workspaceKey)?.type === 'folder') {
    return catalog.existingFolderWorkspaces.has(wsIdentity)
  }
  const repoId = splitWorktreeId(claim.workspaceKey)?.repoId
  return (
    repoId !== undefined && catalog.registeredProjects.has(projectIdentityOf(claim.hostId, repoId))
  )
}

/** Prune persisted secondary window records parents first (projects, bots/mixed-with-bots, workspaces, then tab windows). */
export function pruneRestoredWindowClaims(
  records: readonly PersistedOwnershipWindowRecord[],
  catalog: RestoreCatalogSnapshot
): PrunedRestoreClaimsResult {
  type DecodedSecondaryRecord = {
    readonly record: PersistedOwnershipWindowRecord
    readonly kind: RestoredWindowClaimRecord['kind']
    readonly decoded: WindowOwnershipPayload
  }
  const projectRecords: DecodedSecondaryRecord[] = []
  const botRecords: DecodedSecondaryRecord[] = []
  const workspaceRecords: DecodedSecondaryRecord[] = []
  const tabRecords: DecodedSecondaryRecord[] = []
  const prunedWindowKeys: string[] = []
  const seenWindowKeys = new Set<string>()

  for (const record of records) {
    if (record.kind === 'main') {
      continue
    }
    if (
      !record.windowKey ||
      record.windowKey === MAIN_WINDOW_KEY ||
      seenWindowKeys.has(record.windowKey)
    ) {
      if (record.windowKey) {
        prunedWindowKeys.push(record.windowKey)
      }
      continue
    }
    seenWindowKeys.add(record.windowKey)
    const decoded = decodeWindowOwnershipPayload(record.payload)
    if (!decoded) {
      prunedWindowKeys.push(record.windowKey)
      continue
    }
    if (record.kind === 'project') {
      if (decoded.claims[0].kind !== 'project') {
        prunedWindowKeys.push(record.windowKey)
        continue
      }
      projectRecords.push({ record, kind: 'project', decoded })
    } else if (record.kind === 'tab') {
      if (decoded.claims[0].kind !== 'group') {
        prunedWindowKeys.push(record.windowKey)
        continue
      }
      tabRecords.push({ record, kind: 'tab', decoded })
    } else {
      if (!isSidebarWindowClaims(decoded.claims)) {
        prunedWindowKeys.push(record.windowKey)
        continue
      }
      // Any sidebar window holding a bot claim restores before pure workspace windows so bot homes reserve first.
      if (decoded.claims.some((claim) => claim.kind === 'bot')) {
        botRecords.push({ record, kind: record.kind, decoded })
      } else {
        workspaceRecords.push({ record, kind: record.kind, decoded })
      }
    }
  }

  const ordered = [...projectRecords, ...botRecords, ...workspaceRecords, ...tabRecords]
  const restorable: RestoredWindowClaimRecord[] = []
  const windowClaims: WindowClaims[] = []
  const restoredWindowKeys = new Set<string>()
  const claimedItems = new Set<ClaimItemIdentity>()

  // Reserve every restorable bot home across all saved windows before filtering workspace claims.
  for (const { decoded } of botRecords) {
    for (const claim of decoded.claims) {
      if (claim.kind === 'bot' && isWindowClaimRestorable(claim, catalog)) {
        claimedItems.add(
          claimItemIdentity({
            kind: 'workspace',
            hostId: claim.hostId,
            workspaceKey: claim.homeWorkspaceKey
          })
        )
      }
    }
  }

  for (const { record, kind: recordKind, decoded } of ordered) {
    const remapped =
      catalog.migratedLocalWorktreeIds && catalog.migratedLocalWorktreeIds.size > 0
        ? remapWindowPayload(decoded, localWorkspaceIdRemap(catalog.migratedLocalWorktreeIds))
        : { payload: decoded, changed: false }
    const payload = remapped.payload

    const keptClaims: WindowClaim[] = []
    const prunedClaims: WindowClaim[] = []
    let primarySurvived = false
    for (let index = 0; index < payload.claims.length; index += 1) {
      const claim = payload.claims[index]
      const itemId = claimItemIdentity(claim)
      if (!isWindowClaimRestorable(claim, catalog) || claimedItems.has(itemId)) {
        prunedClaims.push(claim)
        continue
      }
      if (index === 0) {
        primarySurvived = true
      }
      keptClaims.push(claim)
    }
    const survivingClaims = promoteNonFloatingPrimary(keptClaims)

    // Sidebar windows (bot/workspace/mixed) live while any non-floating claim survives; project windows require primary.
    const windowSurvived =
      recordKind === 'project'
        ? primarySurvived
        : recordKind === 'tab'
          ? survivingClaims.some((claim) => claim.kind === 'group')
          : survivingClaims.some(isNonFloatingWindowClaim)
    if (!windowSurvived) {
      prunedWindowKeys.push(record.windowKey)
      continue
    }

    const restoredKind: RestoredWindowClaimRecord['kind'] =
      recordKind === 'project' || recordKind === 'tab'
        ? recordKind
        : survivingClaims[0]?.kind === 'bot'
          ? 'bot'
          : 'workspace'

    // Repoint activeWorkspace when it named a pruned claim, or was cleared to null on a stale pre-fix claim.
    const active = payload.view.activeWorkspace
    const activeWasPruned =
      active !== null &&
      prunedClaims.some(
        (claim) =>
          (claim.kind === 'workspace' &&
            claim.hostId === active.hostId &&
            claim.workspaceKey === active.workspaceKey) ||
          (claim.kind === 'bot' &&
            claim.hostId === active.hostId &&
            claim.homeWorkspaceKey === active.workspaceKey)
      )
    const firstSurviving = survivingClaims[0]
    const needsActiveRepair = activeWasPruned || (remapped.changed && active === null)
    const repairedView = !needsActiveRepair
      ? payload.view
      : firstSurviving?.kind === 'workspace' || firstSurviving?.kind === 'group'
        ? {
            ...payload.view,
            activeWorkspace: {
              hostId: firstSurviving.hostId,
              workspaceKey: firstSurviving.workspaceKey
            }
          }
        : firstSurviving?.kind === 'bot'
          ? {
              ...payload.view,
              activeWorkspace: {
                hostId: firstSurviving.hostId,
                workspaceKey: firstSurviving.homeWorkspaceKey
              }
            }
          : payload.view

    for (const claim of survivingClaims) {
      claimedItems.add(claimItemIdentity(claim))
    }

    const parentWindowKey =
      record.parentWindowKey &&
      record.parentWindowKey !== record.windowKey &&
      restoredWindowKeys.has(record.parentWindowKey)
        ? record.parentWindowKey
        : undefined

    const prunedPayload: WindowOwnershipPayload = {
      v: payload.v,
      claims: survivingClaims,
      view: repairedView
    }

    restoredWindowKeys.add(record.windowKey)
    restorable.push({
      windowKey: record.windowKey,
      kind: restoredKind,
      ...(parentWindowKey !== undefined ? { parentWindowKey } : {}),
      payload: prunedPayload
    })
    windowClaims.push({ windowKey: record.windowKey, claims: survivingClaims })
  }

  return { restorable, windowClaims, prunedWindowKeys }
}
