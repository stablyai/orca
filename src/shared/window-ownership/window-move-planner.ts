import { projectGroupIdFromRepoId } from '../folder-workspaces/folder-workspace-worktree'
import { admitsClaim, hasBotClaimOnWorkspace } from './window-claim-mutations'
import {
  fallbackTitleForWindowClaim,
  formatWindowClaimsTitle,
  formatWindowClaimsTitleParts,
  selectWindowTitleClaims
} from './window-claim-title-format'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  isFloatingTerminalWindowClaim,
  isNonFloatingWindowClaim,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowClaims
} from './window-claims'
import type {
  WindowMoveAction,
  WindowMoveDestination,
  WindowMoveDestinationsResult
} from './window-ownership-contracts'

export type WindowMovePlanAvailability = {
  readonly available: boolean
  /** When true (e.g. an offline bot), releasing back to Main stays enabled while claims disable/refuse. */
  readonly allowReleaseWhenUnavailable?: boolean
  readonly isBotHome?: boolean
}

export type WindowMovePlanInput = {
  readonly item: WindowClaim
  readonly windows: readonly WindowClaims[]
  /** Sparse host-qualified workspace owner map (absent means Main). */
  readonly ownerByWorkspace: Readonly<Record<string, string>>
  /** Sparse per-item non-main release owner map keyed by WorkspaceIdentity. */
  readonly releaseOwnerByWorkspace?: Readonly<Record<string, string>>
  /** Explicit release landing window override for `item` when computed directly by main. */
  readonly releaseOwnerWindowKey?: string
  readonly availability?: WindowMovePlanAvailability
  readonly isWindowLive?: (windowKey: string) => boolean
  readonly mainWindowLabel?: string
  readonly describeClaim?: (claim: WindowClaim) => string | null
  readonly formatOverflow?: (count: number) => string
  readonly fallbackWindowLabel?: (windowKey: string, entry?: WindowClaims) => string
}

export {
  fallbackTitleForWindowClaim,
  formatWindowClaimsTitle,
  formatWindowClaimsTitleParts,
  selectWindowTitleClaims
}

function isUnsupportedMoveItem(
  item: WindowClaim,
  windows: readonly WindowClaims[],
  isBotHome?: boolean
): boolean {
  if (item.kind === 'group') {
    return true
  }
  if (item.kind === 'project') {
    return projectGroupIdFromRepoId(item.repoId) !== null
  }
  if (item.kind === 'workspace') {
    if (isFloatingTerminalWindowClaim(item) || isBotHome) {
      return true
    }
    return hasBotClaimOnWorkspace(windows, item.hostId, item.workspaceKey)
  }
  return false
}

function resolveWindowLabel(
  entry: WindowClaims,
  describeClaim: WindowMovePlanInput['describeClaim'],
  formatOverflow: WindowMovePlanInput['formatOverflow'],
  fallbackWindowLabel: WindowMovePlanInput['fallbackWindowLabel']
): {
  readonly label: string
  readonly namesLabel?: string
  readonly overflowLabel?: string
} {
  if (describeClaim) {
    const titleOptions = {
      fallbackForClaim: fallbackTitleForWindowClaim,
      formatOverflow
    }
    const parts = formatWindowClaimsTitleParts(
      entry.claims,
      (claim) => describeClaim(claim),
      titleOptions
    )
    const label = formatWindowClaimsTitle(
      entry.claims,
      (claim) => describeClaim(claim),
      titleOptions
    )
    if (label) {
      return parts && parts.overflowCount > 0 && parts.overflowLabel
        ? { label, namesLabel: parts.names, overflowLabel: parts.overflowLabel }
        : { label }
    }
  }
  return { label: fallbackWindowLabel?.(entry.windowKey, entry) ?? entry.windowKey }
}

function resolveReleaseOwnerKey(
  item: Exclude<WindowClaim, { kind: 'group' }>,
  directEntry: WindowClaims,
  input: WindowMovePlanInput
): string {
  if (input.releaseOwnerWindowKey !== undefined) {
    return input.releaseOwnerWindowKey
  }
  if (item.kind === 'project') {
    return MAIN_WINDOW_KEY
  }
  const wsIdentity =
    item.kind === 'bot'
      ? workspaceIdentityOf(item.hostId, item.homeWorkspaceKey)
      : workspaceIdentityOf(item.hostId, item.workspaceKey)
  const mapped = input.releaseOwnerByWorkspace?.[wsIdentity]
  if (mapped !== undefined) {
    return mapped
  }
  if (item.kind === 'workspace' && directEntry.parentWindowKey) {
    return directEntry.parentWindowKey
  }
  return MAIN_WINDOW_KEY
}

/**
 * Shared pure destination planner for drag, right-click menus, and RPC.
 * Computes current owner, new-window eligibility, and ordered release/claim destinations.
 */
export function planWindowMoveDestinations(
  input: WindowMovePlanInput
): WindowMoveDestinationsResult {
  const { item, windows, ownerByWorkspace } = input
  if (
    item.kind === 'group' ||
    isUnsupportedMoveItem(item, windows, input.availability?.isBotHome)
  ) {
    return { currentOwnerWindowKey: MAIN_WINDOW_KEY, canOpenInNewWindow: false, destinations: [] }
  }

  const itemId = claimItemIdentity(item)
  const directEntry = windows.find(
    (entry) =>
      entry.windowKey !== MAIN_WINDOW_KEY &&
      entry.claims.some((claim) => claimItemIdentity(claim) === itemId)
  )

  const currentOwnerWindowKey =
    item.kind === 'workspace'
      ? (ownerByWorkspace[workspaceIdentityOf(item.hostId, item.workspaceKey)] ??
        directEntry?.windowKey ??
        MAIN_WINDOW_KEY)
      : item.kind === 'bot'
        ? (ownerByWorkspace[workspaceIdentityOf(item.hostId, item.homeWorkspaceKey)] ??
          directEntry?.windowKey ??
          MAIN_WINDOW_KEY)
        : (directEntry?.windowKey ?? MAIN_WINDOW_KEY)

  const available = input.availability?.available ?? true
  const allowReleaseWhenUnavailable = input.availability?.allowReleaseWhenUnavailable ?? false
  if (!available && !allowReleaseWhenUnavailable) {
    return { currentOwnerWindowKey, canOpenInNewWindow: false, destinations: [] }
  }

  // Floating terminal is ephemeral (W11) and must never count as a second item for tear-off eligibility.
  const directNonFloating = directEntry ? directEntry.claims.filter(isNonFloatingWindowClaim) : []
  const alreadySoleNonFloatingClaim =
    directEntry !== undefined &&
    directNonFloating.length === 1 &&
    claimItemIdentity(directNonFloating[0]) === itemId

  const canOpenInNewWindow = !alreadySoleNonFloatingClaim
  const isLive = input.isWindowLive ?? (() => true)
  const mainWindowLabel = input.mainWindowLabel ?? 'Main Window'
  const destinations: WindowMoveDestination[] = []
  const seenTargets = new Set<string>()

  if (directEntry && directEntry.windowKey !== MAIN_WINDOW_KEY) {
    const releaseOwner = resolveReleaseOwnerKey(item, directEntry, input)
    if (releaseOwner !== directEntry.windowKey) {
      if (releaseOwner === MAIN_WINDOW_KEY) {
        destinations.push({
          kind: 'main',
          windowKey: MAIN_WINDOW_KEY,
          label: mainWindowLabel,
          action: 'release',
          releaseWindowKey: directEntry.windowKey
        })
        seenTargets.add(MAIN_WINDOW_KEY)
      } else if (item.kind === 'workspace' && isLive(releaseOwner)) {
        const parentEntry = windows.find((entry) => entry.windowKey === releaseOwner)
        const targetPrimary = parentEntry?.claims.find(isNonFloatingWindowClaim)
        if (
          parentEntry &&
          (targetPrimary?.kind === 'project' ||
            targetPrimary?.kind === 'bot' ||
            targetPrimary?.kind === 'workspace')
        ) {
          destinations.push({
            kind: targetPrimary.kind,
            windowKey: releaseOwner,
            ...resolveWindowLabel(
              parentEntry,
              input.describeClaim,
              input.formatOverflow,
              input.fallbackWindowLabel
            ),
            action: 'release',
            releaseWindowKey: directEntry.windowKey
          })
          seenTargets.add(releaseOwner)
        }
      }
    }
  }

  for (const entry of windows) {
    if (
      !entry.windowKey ||
      entry.windowKey === MAIN_WINDOW_KEY ||
      entry.windowKey === currentOwnerWindowKey ||
      seenTargets.has(entry.windowKey) ||
      !isLive(entry.windowKey)
    ) {
      continue
    }
    const primary = entry.claims.find(isNonFloatingWindowClaim)
    if (
      !primary ||
      (primary.kind !== 'project' && primary.kind !== 'bot' && primary.kind !== 'workspace') ||
      !admitsClaim(entry.claims, item)
    ) {
      continue
    }
    destinations.push({
      kind: primary.kind,
      windowKey: entry.windowKey,
      ...resolveWindowLabel(
        entry,
        input.describeClaim,
        input.formatOverflow,
        input.fallbackWindowLabel
      ),
      action: 'claim',
      ...(!available ? { disabled: true } : {})
    })
    seenTargets.add(entry.windowKey)
  }

  return {
    currentOwnerWindowKey,
    canOpenInNewWindow,
    destinations
  }
}

/** Plan the concrete action (`claim`, `release`, `new-window`, or `refuse`) for a single target (`null` or `'new-window'` for tear-off). */
export function planWindowMoveAction(
  input: WindowMovePlanInput,
  target: string | null,
  options?: { readonly sourceWindowKey?: string }
): WindowMoveAction {
  if (isUnsupportedMoveItem(input.item, input.windows, input.availability?.isBotHome)) {
    return { action: 'refuse', reason: 'unsupported_item' }
  }
  const available = input.availability?.available ?? true
  const allowReleaseWhenUnavailable = input.availability?.allowReleaseWhenUnavailable ?? false
  if (!available && !allowReleaseWhenUnavailable) {
    return { action: 'refuse', reason: 'unavailable' }
  }

  const plan = planWindowMoveDestinations(input)
  if (
    options?.sourceWindowKey !== undefined &&
    plan.currentOwnerWindowKey !== options.sourceWindowKey
  ) {
    return { action: 'refuse', reason: 'not_owned_by_source' }
  }

  if (target === null || target === 'new-window') {
    if (!available) {
      return { action: 'refuse', reason: 'unavailable' }
    }
    return plan.canOpenInNewWindow
      ? { action: 'new-window' }
      : { action: 'refuse', reason: 'already_sole_claim' }
  }

  if (target === plan.currentOwnerWindowKey) {
    return { action: 'refuse', reason: 'same_window' }
  }

  const destination = plan.destinations.find((entry) => entry.windowKey === target)
  if (!destination) {
    return { action: 'refuse', reason: 'incompatible_target' }
  }
  if (destination.disabled) {
    return { action: 'refuse', reason: 'unavailable' }
  }
  if (destination.action === 'release') {
    return {
      action: 'release',
      releaseWindowKey: destination.releaseWindowKey,
      landingWindowKey: destination.windowKey
    }
  }
  return { action: 'claim', targetWindowKey: destination.windowKey }
}
