import { DEFAULT_LOCAL_ORCA_PROFILE_ID, type OrcaProfileSummary } from './orca-profiles'

export type RenameOrcaProfileArgs = {
  profileId: string
  name: string
}

export type DeleteOrcaProfileArgs = {
  profileId: string
}

export const ORCA_PROFILE_NAME_MAX_LENGTH = 80

/** The name a rename stores, or null when nothing would be left to show. */
export function normalizeOrcaProfileName(value: unknown): string | null {
  const name =
    typeof value === 'string' ? value.trim().slice(0, ORCA_PROFILE_NAME_MAX_LENGTH).trimEnd() : ''
  return name.length > 0 ? name : null
}

/** The avatar letter for a name; `fallback` covers a name with no letter or digit to show. */
export function orcaProfileInitial(name: string, fallback: string): string {
  return (name.match(/[A-Za-z0-9]/)?.[0] ?? fallback).toUpperCase()
}

export type OrcaProfileDeleteBlockedReason =
  /** Its store is the one this process is writing to. */
  | 'active'
  /** It owns the pre-profile layout: the legacy browser partition, and the CLI hook and serve lookups. */
  | 'default'
  /** Its cloud session is only revoked by its own sign-out. */
  | 'signed-in'
  /** A switch leaves browser sessions and terminals of the profile it left alive in this process. */
  | 'restart-required'

export function orcaProfileDeleteBlockedReason(
  profile: Pick<OrcaProfileSummary, 'id' | 'kind'>,
  activeProfileId: string | null,
  openedThisRunProfileIds: readonly string[]
): OrcaProfileDeleteBlockedReason | null {
  if (profile.id === activeProfileId) {
    return 'active'
  }
  if (profile.id === DEFAULT_LOCAL_ORCA_PROFILE_ID) {
    return 'default'
  }
  if (profile.kind === 'cloud-linked') {
    return 'signed-in'
  }
  return openedThisRunProfileIds.includes(profile.id) ? 'restart-required' : null
}
