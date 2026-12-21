import { sliceAtCodeUnitLimit } from '../text/surrogate-safe-text-slice'
import { getWorktreePathBasenameFromId } from '../worktree/id'
import { isNonFloatingWindowClaim, type WindowClaim } from './window-claims'

export const MAX_WINDOW_TITLE_ITEMS = 3
export const MAX_OVERFLOW_TITLE_NAMES_LENGTH = 56

export type WindowClaimsTitleParts = {
  readonly names: string
  readonly overflowCount: number
  readonly overflowLabel: string | null
}

export type FormatWindowClaimsTitleOptions = {
  readonly fallbackForClaim?: (claim: WindowClaim) => string | null | undefined
  readonly formatOverflow?: (count: number) => string
  readonly maxOverflowNamesLength?: number
}

/** Qualify a window claim label with its remote host label when non-local. */
export function formatQualifiedWindowClaimLabel(label: string, hostLabel?: string | null): string {
  const trimmedHost = hostLabel?.trim()
  return trimmedHost ? `${label} (${trimmedHost})` : label
}

/** Format a workspace window claim as `repo · branch` (when repo differs) plus optional host qualifier. */
export function formatWorkspaceWindowClaimLabel(args: {
  readonly workspaceLabel: string
  readonly repoName?: string | null
  readonly hostLabel?: string | null
}): string {
  const repoName = args.repoName?.trim() || null
  const baseTitle =
    repoName && repoName !== args.workspaceLabel
      ? `${repoName} · ${args.workspaceLabel}`
      : args.workspaceLabel
  return formatQualifiedWindowClaimLabel(baseTitle, args.hostLabel)
}

/** Claims that name a secondary window (non-floating claims, collapsed to 1 for tab-group windows). */
export function selectWindowTitleClaims(
  claims: readonly WindowClaim[] | undefined
): readonly WindowClaim[] {
  if (!claims || claims.length === 0) {
    return []
  }
  const nonFloating = claims.filter(isNonFloatingWindowClaim)
  const titleClaims = nonFloating.length > 0 ? nonFloating : claims
  // Tab windows hold tab-group claims of a single workspace; name that workspace once.
  if (titleClaims[0]?.kind === 'group') {
    return [titleClaims[0]]
  }
  return titleClaims
}

/** Per-claim fallback title when a claim is missing from the local display catalog. */
export function fallbackTitleForWindowClaim(claim: WindowClaim): string {
  switch (claim.kind) {
    case 'project':
      return claim.repoId
    case 'bot':
      return claim.botId
    case 'workspace':
      return getWorktreePathBasenameFromId(claim.workspaceKey) ?? claim.workspaceKey
    case 'group':
      return claim.groupId
  }
}

function normalizeTitleOptions(
  fallbackOrOptions?:
    | ((claim: WindowClaim) => string | null | undefined)
    | FormatWindowClaimsTitleOptions
): FormatWindowClaimsTitleOptions {
  if (typeof fallbackOrOptions === 'function') {
    return { fallbackForClaim: fallbackOrOptions }
  }
  return fallbackOrOptions ?? {}
}

function shortenNamesForOverflow(names: string, maxLength: number): string {
  if (names.length <= maxLength || maxLength < 2) {
    return names
  }
  return `${sliceAtCodeUnitLimit(names, maxLength - 1).trimEnd()}…`
}

/** Format structured title parts (`names` + optional `and N more`) capped at 3 names. */
export function formatWindowClaimsTitleParts(
  claims: readonly WindowClaim[] | undefined,
  describeClaim: (claim: WindowClaim, index: number) => string | null | undefined,
  fallbackOrOptions?:
    | ((claim: WindowClaim) => string | null | undefined)
    | FormatWindowClaimsTitleOptions
): WindowClaimsTitleParts | null {
  const titleClaims = selectWindowTitleClaims(claims)
  if (titleClaims.length === 0) {
    return null
  }
  const options = normalizeTitleOptions(fallbackOrOptions)
  let describedAny = false
  const resolved = titleClaims.map((claim, index) => {
    const label = describeClaim(claim, index)?.trim()
    if (label) {
      describedAny = true
      return label
    }
    return null
  })
  if (!describedAny) {
    return null
  }
  const labels: string[] = []
  for (let i = 0; i < titleClaims.length; i += 1) {
    const label = resolved[i] ?? options.fallbackForClaim?.(titleClaims[i])?.trim()
    if (label) {
      labels.push(label)
    }
  }
  if (labels.length === 0) {
    return null
  }
  if (labels.length <= MAX_WINDOW_TITLE_ITEMS) {
    return { names: labels.join(', '), overflowCount: 0, overflowLabel: null }
  }
  const shown = labels.slice(0, MAX_WINDOW_TITLE_ITEMS).join(', ')
  const overflowCount = labels.length - MAX_WINDOW_TITLE_ITEMS
  const overflowLabel =
    options.formatOverflow?.(overflowCount)?.trim() || `and ${overflowCount} more`
  return { names: shown, overflowCount, overflowLabel }
}

/** Format a secondary window title listing up to 3 held non-floating items plus `and N more`. */
export function formatWindowClaimsTitle(
  claims: readonly WindowClaim[] | undefined,
  describeClaim: (claim: WindowClaim, index: number) => string | null | undefined,
  fallbackOrOptions?:
    | ((claim: WindowClaim) => string | null | undefined)
    | FormatWindowClaimsTitleOptions
): string | null {
  const options = normalizeTitleOptions(fallbackOrOptions)
  const parts = formatWindowClaimsTitleParts(claims, describeClaim, options)
  if (!parts) {
    return null
  }
  if (parts.overflowCount === 0 || !parts.overflowLabel) {
    return parts.names
  }
  const maxLen = options.maxOverflowNamesLength ?? MAX_OVERFLOW_TITLE_NAMES_LENGTH
  const displayNames = shortenNamesForOverflow(parts.names, maxLen)
  return `${displayNames} ${parts.overflowLabel}`
}
