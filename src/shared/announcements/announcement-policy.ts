import type { OrcaCloudCapabilities } from '../orca-profiles/orca-profiles'
import type { RemoteAnnouncement } from './remote-announcement'

/** A fallback response can lose the SSO flag. Team membership alone is eligible. */
export function allowsCloudAnnouncements(capabilities: OrcaCloudCapabilities | undefined): boolean {
  return (
    capabilities?.refreshedAtSource === 'server' &&
    !capabilities.invalidEnterpriseSso &&
    (!Object.hasOwn(capabilities.flags, 'enterprise.sso') ||
      capabilities.flags['enterprise.sso'] === false)
  )
}

export function isAnnouncementForMember(
  { startsAt }: RemoteAnnouncement,
  joinedAt: number | null
): boolean {
  return joinedAt !== null && joinedAt < Date.parse(startsAt)
}
