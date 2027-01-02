import { projectGroupIdFromRepoId } from '../folder-workspaces/folder-workspace-worktree'
import { indexWindowClaims, type WindowClaimIndex } from './window-claim-conflicts'
import { admitsClaim } from './window-claim-mutations'
import {
  fallbackTitleForWindowClaim,
  formatWindowClaimsTitleFromParts,
  formatWindowClaimsTitleParts
} from './window-claim-title-format'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  isFloatingTerminalWindowClaim,
  isNonFloatingWindowClaim,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowClaims,
  type WindowOwnershipSnapshot
} from './window-claims'
import type {
  WindowDropHighlightItem,
  WindowMoveAction,
  WindowMoveDestination,
  WindowMoveDestinationsResult,
  WindowMovePlanAvailability
} from './window-ownership-contracts'

export type WindowMovePlanInput = {
  readonly item: WindowClaim
  readonly windows: readonly WindowClaims[]
  /** `indexWindowClaims(windows)`, passed when several items are planned against the same windows. */
  readonly claimIndex?: WindowClaimIndex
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

/** True when `claims` holds exactly one non-floating claim matching `predicate` (floating terminals are ephemeral). */
export function isSoleNonFloatingClaim(
  claims: readonly WindowClaim[] | undefined,
  predicate: (claim: WindowClaim) => boolean
): boolean {
  if (!claims) {
    return false
  }
  const first = claims.find(isNonFloatingWindowClaim)
  return (
    first !== undefined &&
    predicate(first) &&
    claims.every((claim) => claim === first || !isNonFloatingWindowClaim(claim))
  )
}

export function isUnsupportedMoveItem(
  item: WindowClaim,
  { botHomes }: WindowClaimIndex,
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
    return botHomes.has(workspaceIdentityOf(item.hostId, item.workspaceKey))
  }
  return false
}

export function resolveWindowLabel(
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
    const parts = formatWindowClaimsTitleParts(entry.claims, (claim) => describeClaim(claim), {
      fallbackForClaim: fallbackTitleForWindowClaim,
      formatOverflow
    })
    if (parts) {
      const label = formatWindowClaimsTitleFromParts(parts)
      return parts.overflowCount > 0 && parts.overflowLabel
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
  const mapped = input.releaseOwnerByWorkspace?.[movedIdentityOf(item)]
  if (mapped !== undefined) {
    return mapped
  }
  if (item.kind === 'workspace' && directEntry.parentWindowKey) {
    return directEntry.parentWindowKey
  }
  return MAIN_WINDOW_KEY
}

function movedIdentityOf(claim: WindowClaim): string {
  return claim.kind === 'project' || claim.kind === 'group'
    ? claimItemIdentity(claim)
    : workspaceIdentityOf(
        claim.hostId,
        claim.kind === 'bot' ? claim.homeWorkspaceKey : claim.workspaceKey
      )
}

type MoveTargetKind = 'project' | 'bot' | 'workspace'

/** What a window shows first, when that is something an item can move next to. */
function moveTargetKindOf(entry: WindowClaims): MoveTargetKind | null {
  const kind = entry.claims.find(isNonFloatingWindowClaim)?.kind
  return kind === 'project' || kind === 'bot' || kind === 'workspace' ? kind : null
}

/** The window an item goes back to when its own window gives it up. */
function releaseDestination(
  input: WindowMovePlanInput,
  item: Exclude<WindowClaim, { kind: 'group' }>,
  holder: WindowClaims,
  isLive: (windowKey: string) => boolean
): WindowMoveDestination | null {
  const ownerKey = resolveReleaseOwnerKey(item, holder, input)
  if (ownerKey === holder.windowKey) {
    return null
  }
  if (ownerKey === MAIN_WINDOW_KEY) {
    return {
      kind: 'main',
      windowKey: MAIN_WINDOW_KEY,
      label: input.mainWindowLabel ?? 'Main Window',
      action: 'release',
      releaseWindowKey: holder.windowKey
    }
  }
  if (item.kind !== 'workspace' || !isLive(ownerKey)) {
    return null
  }
  const owner = input.windows.find((entry) => entry.windowKey === ownerKey)
  const kind = owner && moveTargetKindOf(owner)
  if (!kind) {
    return null
  }
  return {
    kind,
    windowKey: ownerKey,
    ...resolveWindowLabel(
      owner,
      input.describeClaim,
      input.formatOverflow,
      input.fallbackWindowLabel
    ),
    action: 'release',
    releaseWindowKey: holder.windowKey
  }
}

/**
 * Shared pure destination planner for drag, right-click menus, and RPC.
 * Computes current owner, new-window eligibility, and ordered release/claim destinations.
 */
export function planWindowMoveDestinations(
  input: WindowMovePlanInput
): WindowMoveDestinationsResult {
  const { item, windows, ownerByWorkspace, claimIndex = indexWindowClaims(windows) } = input
  if (
    item.kind === 'group' ||
    isUnsupportedMoveItem(item, claimIndex, input.availability?.isBotHome)
  ) {
    return { currentOwnerWindowKey: MAIN_WINDOW_KEY, canOpenInNewWindow: false, destinations: [] }
  }

  const itemId = claimItemIdentity(item)
  const directEntry = claimIndex.holderByItem.get(itemId)

  const currentOwnerWindowKey =
    (item.kind === 'project' ? undefined : ownerByWorkspace[movedIdentityOf(item)]) ??
    directEntry?.windowKey ??
    MAIN_WINDOW_KEY

  const available = input.availability?.available ?? true
  const allowReleaseWhenUnavailable = input.availability?.allowReleaseWhenUnavailable ?? false
  if (!available && !allowReleaseWhenUnavailable) {
    return { currentOwnerWindowKey, canOpenInNewWindow: false, destinations: [] }
  }

  const alreadySoleNonFloatingClaim = isSoleNonFloatingClaim(
    directEntry?.claims,
    (claim) => claimItemIdentity(claim) === itemId
  )

  const canOpenInNewWindow = !alreadySoleNonFloatingClaim
  const isLive = input.isWindowLive ?? (() => true)
  const destinations: WindowMoveDestination[] = []
  const seenTargets = new Set<string>()

  if (directEntry && directEntry.windowKey !== MAIN_WINDOW_KEY) {
    const release = releaseDestination(input, item, directEntry, isLive)
    if (release) {
      destinations.push(release)
      seenTargets.add(release.windowKey)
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
    const kind = moveTargetKindOf(entry)
    if (
      !kind ||
      !(item.kind === 'project'
        ? admitsClaim(entry.claims, item)
        : claimIndex.sidebarWindows.has(entry))
    ) {
      continue
    }
    destinations.push({
      kind,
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
function planWindowMoveAction(
  input: WindowMovePlanInput,
  target: string | null,
  options?: { readonly sourceWindowKey?: string }
): WindowMoveAction {
  const claimIndex = input.claimIndex ?? indexWindowClaims(input.windows)
  if (isUnsupportedMoveItem(input.item, claimIndex, input.availability?.isBotHome)) {
    return { action: 'refuse', reason: 'unsupported_item' }
  }
  const available = input.availability?.available ?? true
  const allowReleaseWhenUnavailable = input.availability?.allowReleaseWhenUnavailable ?? false
  if (!available && !allowReleaseWhenUnavailable) {
    return { action: 'refuse', reason: 'unavailable' }
  }

  const plan = planWindowMoveDestinations({ ...input, claimIndex })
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

/** Plans dragged items as one move. One that can't go there on its own, but whose parent is dragged
 *  too, has no action of its own: it follows. */
export function planWindowMoveActions(
  items: readonly WindowDropHighlightItem[],
  snapshot: WindowOwnershipSnapshot,
  target: string | null,
  sourceWindowKey: string,
  isWindowLive?: (windowKey: string) => boolean
): WindowMoveAction[] {
  const { claims: windows, enclosingClaimByWorkspace = {}, ...owners } = snapshot
  const shared = { ...owners, windows, isWindowLive, claimIndex: indexWindowClaims(windows) }
  const dragged = new Set<string | undefined>(items.map(({ claim }) => movedIdentityOf(claim)))
  return items.flatMap(({ claim, availability }) => {
    const input = { ...shared, item: claim, availability }
    const action = planWindowMoveAction(input, target, { sourceWindowKey })
    const follows =
      action.action === 'refuse' &&
      action.reason === 'incompatible_target' &&
      dragged.has(enclosingClaimByWorkspace[movedIdentityOf(claim)])
    return follows ? [] : [action]
  })
}
