import './constants'
import { ORCA_BROWSER_PARTITION } from '../browser/browser-session-partition'
import type { ExecutionHostId } from '../execution-host/execution-host'
import type { HostCopyCode } from '../host-copy/host-copy'
import type { OrcaCloudCapabilities } from './orca-cloud-capabilities'
import type { OrcaManagedAuthGateState } from './orca-managed-policy'

export const ORCA_PROFILE_INDEX_SCHEMA_VERSION = 1
export const DEFAULT_LOCAL_ORCA_PROFILE_ID = 'local-default'
export const DEFAULT_LOCAL_ORCA_PROFILE_NAME = 'Personal'
export {
  ORCA_PROFILE_AUTH_STATUS_CHANGED_CHANNEL,
  ORCA_PROFILE_SIGN_IN_PROGRESS_CHANGED_CHANNEL
} from './orca-profile-channels'
const LEGACY_ORCA_BROWSER_SESSION_PARTITION_PREFIX = 'persist:orca-browser-session-'

type OrcaProfileAvatar = {
  kind: 'initials'
  initials: string
  color: 'neutral'
}

type OrcaProfileKind = 'local' | 'cloud-linked'

export type OrcaProfileCloudSummary = {
  cloudProfileId: string
  userId: string
  email: string
  displayName?: string
  activeOrgId?: string
  activeOrgName?: string
  linkedAt: number
  lastAgentCliLock?: {
    profileId: string
    userId: string
    cloudProfileId: string
    mode: 'not_governed' | 'member' | 'off' | 'remind' | 'auto' | 'unknown'
  }
  /** Persisted when a revoked/rejected session is cleared; cleared on sign-in or explicit sign-out. */
  unexpectedSignoutEventId?: string
}

export type OrcaCloudOrgSummary = {
  orgId: string
  name: string
  role?: string
}

export type { OrcaCloudCapabilities } from './orca-cloud-capabilities'

export type OrcaCloudSessionPersistence = 'none' | 'encrypted' | 'memory-only' | 'dev-plaintext'

export type OrcaProfileAuthState = 'local' | 'unconfigured' | 'connected' | 'reconnect-required'

export type OrcaAccountAvatarSession = {
  userId: string
  signInOrigin?: string
  profileId: string
  generation: number
}

export type OrcaProfileAuthStatus = {
  activeProfileId: string
  configured: boolean
  /** Configured Orca Cloud sign-in origin (e.g. production or staging), when cloud auth is configured. */
  signInOrigin?: string
  state: OrcaProfileAuthState
  persistence: OrcaCloudSessionPersistence
  cloud?: OrcaProfileCloudSummary
  organizations?: OrcaCloudOrgSummary[]
  capabilities?: OrcaCloudCapabilities
  managedGate?: OrcaManagedAuthGateState
  credentialError?: string
  setupMessage?: string
}

export type OrcaProfileSummary = {
  id: string
  name: string
  avatar: OrcaProfileAvatar
  kind: OrcaProfileKind
  createdAt: number
  updatedAt: number
  lastOpenedAt: number
  cloud?: OrcaProfileCloudSummary
}

export type OrcaProfileIndex = {
  schemaVersion: number
  activeProfileId: string
  profiles: OrcaProfileSummary[]
}

export type OrcaProfileListState = {
  activeProfileId: string
  profiles: OrcaProfileSummary[]
}

export type OrcaProfileListResult = OrcaProfileListState & {
  // Gate the multi-profile switcher; default builds use one-profile account menus.
  multiProfileUi: boolean
}

export type CreateLocalOrcaProfileArgs = {
  name?: string
}

export type CreateLocalOrcaProfileResult = OrcaProfileListState & {
  profile: OrcaProfileSummary
}

export type CreateCloudLinkedOrcaProfileArgs = {
  orgId?: string
  name?: string
}

export type SwitchOrcaProfileArgs = {
  profileId: string
}

/** A committed switch or move always quits; relaunch-failed means the user must reopen Orca. */
export type OrcaProfileAppExit = 'relaunching' | 'relaunch-failed'

export type SwitchOrcaProfileResult = {
  status: 'already-active' | OrcaProfileAppExit
}

type TransferOrcaProfileProjectMode = 'move' | 'copy'

export type TransferOrcaProfileProjectArgs = {
  sourceProfileId: string
  targetProfileId: string
  repoId: string
  mode: TransferOrcaProfileProjectMode
}

export type FindOrcaProfileProjectsByPathArgs = {
  path: string
  connectionId?: string | null
  executionHostId?: ExecutionHostId | null
  excludeProfileId?: string | null
}

type OrcaProfileProjectPresence = {
  profileId: string
  profileName: string
  profileKind: OrcaProfileKind
  repoId: string
  repoName: string
}

export type FindOrcaProfileProjectsByPathResult = {
  projects: OrcaProfileProjectPresence[]
}

export type TransferOrcaProfileProjectResult =
  | {
      status: 'transferred'
      mode: TransferOrcaProfileProjectMode
      sourceProfileId: string
      targetProfileId: string
      sourceRepoId: string
      targetRepoId: string
      targetProjectId: string | null
      appExit?: OrcaProfileAppExit
    }
  | {
      status: 'duplicate-target'
      sourceProfileId: string
      targetProfileId: string
      sourceRepoId: string
      duplicateRepoId: string
    }

/** A sign-in in flight; `link` is set only while the browser has not answered yet. */
export type OrcaCloudSignInProgress = { link: string | null }

export type ConnectCurrentOrcaProfileResult =
  | {
      status: 'connected'
      auth: OrcaProfileAuthStatus
      activeProfileId: string
      profiles: OrcaProfileSummary[]
    }
  | {
      status: 'unconfigured'
      auth: OrcaProfileAuthStatus
    }
  | {
      status: 'cancelled'
      auth: OrcaProfileAuthStatus
    }
  | {
      status: 'timed-out'
      auth: OrcaProfileAuthStatus
    }
  | {
      status: 'failed'
      auth: OrcaProfileAuthStatus
      error: string
      /** A HOST_COPY code for `error`, so a client can show it in its own language. */
      errorCode?: HostCopyCode
      errorParams?: Record<string, string>
    }

export type CreateCloudLinkedOrcaProfileResult =
  | {
      status: 'created'
      auth: OrcaProfileAuthStatus
      activeProfileId: string
      profiles: OrcaProfileSummary[]
      profile: OrcaProfileSummary
    }
  | {
      status: 'unconfigured' | 'reconnect-required'
      auth: OrcaProfileAuthStatus
    }
  | {
      status: 'failed'
      auth: OrcaProfileAuthStatus
      error: string
    }

export type SignOutCurrentOrcaProfileArgs = {
  /** Signs out only while this account is the linked one; any other account is left alone. */
  expectedUserId: string
}

export type SignOutCurrentOrcaProfileResult =
  | {
      status: 'signed-out'
      auth: OrcaProfileAuthStatus
      activeProfileId: string
      profiles: OrcaProfileSummary[]
    }
  | { status: 'account-changed'; auth: OrcaProfileAuthStatus }

export type SelectOrcaProfileOrgArgs = {
  orgId: string
}

export type SelectOrcaProfileOrgResult =
  | {
      status: 'selected'
      auth: OrcaProfileAuthStatus
      activeProfileId: string
      profiles: OrcaProfileSummary[]
    }
  | {
      status: 'unconfigured' | 'reconnect-required'
      auth: OrcaProfileAuthStatus
    }
  | {
      status: 'failed'
      auth: OrcaProfileAuthStatus
      error: string
    }

export type RefreshCurrentOrcaProfileAuthResult =
  | {
      status: 'refreshed'
      auth: OrcaProfileAuthStatus
      activeProfileId: string
      profiles: OrcaProfileSummary[]
    }
  | {
      status: 'local' | 'unconfigured' | 'reconnect-required'
      auth: OrcaProfileAuthStatus
    }
  | {
      status: 'failed'
      auth: OrcaProfileAuthStatus
      error: string
    }

export function createDefaultLocalOrcaProfile(now: number): OrcaProfileSummary {
  return {
    id: DEFAULT_LOCAL_ORCA_PROFILE_ID,
    name: DEFAULT_LOCAL_ORCA_PROFILE_NAME,
    avatar: { kind: 'initials', initials: 'P', color: 'neutral' },
    kind: 'local',
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now
  }
}

function profilePartitionHash(value: string): string {
  let hash = 2166136261
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

function getOrcaProfileBrowserPartitionSegment(profileId: string): string {
  const safe = profileId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48) || 'profile'
  return `${safe}-${profilePartitionHash(profileId)}`
}

export function getOrcaProfileBrowserDefaultPartition(profileId: string): string {
  if (profileId === DEFAULT_LOCAL_ORCA_PROFILE_ID) {
    return ORCA_BROWSER_PARTITION
  }
  return `persist:orca-profile-${getOrcaProfileBrowserPartitionSegment(profileId)}-browser-default`
}

export function getOrcaProfileBrowserSessionPartition(
  profileId: string,
  browserSessionProfileId: string
): string {
  if (profileId === DEFAULT_LOCAL_ORCA_PROFILE_ID) {
    return `${LEGACY_ORCA_BROWSER_SESSION_PARTITION_PREFIX}${browserSessionProfileId}`
  }
  return `persist:orca-profile-${getOrcaProfileBrowserPartitionSegment(
    profileId
  )}-browser-session-${browserSessionProfileId}`
}
