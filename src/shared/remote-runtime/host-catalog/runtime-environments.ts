import { pairedTeammateViewAuth } from '../pairing/paired-teammate-views'
import { PAIRING_OFFER_VERSION, type PairingOffer } from '../pairing/mobile-relay-pairing-offer'
import {
  pairedRuntimeConnectionFromOffer,
  type PairedRuntimeConnection
} from '../pairing/paired-runtime-connection'
import {
  isRuntimeRelayEndpoint,
  redactRuntimeRelayEndpoint
} from '../pairing/runtime-relay-endpoint'
import { sharedHostConnection } from '../pairing/shared-host-keys'
import type { WslHostServerStop } from '../wsl-hosts/wsl-host-types'
import { isRuntimeOwnedSshTargetId } from '../../execution-host/execution-host'
import {
  getManagedOrcadSshTargetId,
  type ManagedOrcadDeploymentSummary
} from '../../execution-host/managed-orcad-execution-host'
import {
  KnownRuntimeEnvironmentSchema,
  type KnownRuntimeEnvironment,
  type OrcadDeploymentLink,
  type OrcadSshDeploymentLink,
  type OrcadWslDeploymentLink,
  type PublicRuntimeAccessEndpoint,
  type RuntimeEnvironmentSource,
  type RuntimeSshTunnelLink
} from './runtime-environment-schemas'

export {
  RuntimeAccessEndpointSchema,
  RuntimeSshTunnelLinkSchema,
  RuntimeSshAccessLinkSchema,
  RuntimeSshAccessOperationSchema,
  PersistedRuntimeEnvironmentSchema,
  KnownRuntimeEnvironmentSchema,
  RuntimeEnvironmentStoreSchema,
  getPreferredLoopbackRuntimePort,
  type RuntimeEnvironmentSource,
  type RuntimeSshTunnelLink,
  type OrcadSshDeploymentLink,
  type OrcadDeploymentLink,
  type RuntimeSshAccessOperation,
  type PersistedRuntimeEnvironment,
  type KnownRuntimeEnvironment,
  type RuntimeEnvironmentStore
} from './runtime-environment-schemas'

/** The managed deployment Orca owns over SSH; undefined for none or a WSL one. */
export function getOrcadSshDeployment(environment: {
  orcadDeployment?: OrcadDeploymentLink | null
}): OrcadSshDeploymentLink | undefined {
  const deployment = environment.orcadDeployment
  return deployment && deployment.kind !== 'wsl' ? deployment : undefined
}

export type PublicKnownRuntimeEnvironment = Omit<KnownRuntimeEnvironment, 'endpoints'> & {
  endpoints: PublicRuntimeAccessEndpoint[]
  /** Digest of the host's persisted E2EE public key, which its pairing handshake proves. */
  hostKeyFingerprint?: string
  /** Orchestration peer fingerprint (base64url SHA-256 of raw host public key bytes) for direct pairings. */
  peerFingerprint?: string
}

/** `serverStop` only for a host whose owning service stops a server (a WSL host). */
export type RuntimeEnvironmentRemoval = {
  removed: PublicKnownRuntimeEnvironment
  serverStop?: WslHostServerStop
}

export function redactRuntimeEnvironment(
  environment: KnownRuntimeEnvironment
): PublicKnownRuntimeEnvironment {
  return {
    ...environment,
    endpoints: environment.endpoints.map(
      ({ deviceToken: _deviceToken, publicKeyB64: _key, ...rest }) => ({
        ...rest,
        endpoint: redactRuntimeRelayEndpoint(rest.endpoint)
      })
    )
  }
}

export function createEnvironmentFromPairingOffer(args: {
  id: string
  name: string
  now: number
  offer: PairingOffer
  runtimeId?: string | null
  hostPlatform?: NodeJS.Platform
  source?: RuntimeEnvironmentSource
  connectionDependency?: 'ssh-tunnel'
}): KnownRuntimeEnvironment {
  const endpointId = `ws-${args.id}`
  return KnownRuntimeEnvironmentSchema.parse({
    id: args.id,
    name: args.name,
    createdAt: args.now,
    updatedAt: args.now,
    pairingRevision: args.now,
    ...(args.offer.pairedDeviceId ? { pairedDeviceId: args.offer.pairedDeviceId } : {}),
    lastUsedAt: null,
    runtimeId: args.runtimeId ?? null,
    ...(args.hostPlatform ? { hostPlatform: args.hostPlatform } : {}),
    ...(args.source ? { source: args.source } : {}),
    ...(args.connectionDependency ? { connectionDependency: args.connectionDependency } : {}),
    endpoints: [
      {
        id: endpointId,
        kind: 'websocket',
        label: 'WebSocket',
        endpoint: args.offer.endpoint,
        deviceToken: args.offer.deviceToken,
        publicKeyB64: args.offer.publicKeyB64
      }
    ],
    preferredEndpointId: endpointId
  })
}

/** A recipe VM's own server: paired by its recipe, or deployed by Orca over the VM's SSH target. */
export function isEphemeralVmRuntimeEnvironment(environment: {
  source?: RuntimeEnvironmentSource
  orcadDeployment?: ManagedOrcadDeploymentSummary | null
}): boolean {
  return (
    environment.source === 'ephemeral-vm' ||
    isRuntimeOwnedSshTargetId(getManagedOrcadSshTargetId(environment))
  )
}

/** Includes an SSH recipe VM's server: Orca deploys it, and only its server row can update it by hand. */
function isUserManagedRuntimeEnvironment(
  environment: Pick<PublicKnownRuntimeEnvironment, 'source'>
): boolean {
  return environment.source !== 'ephemeral-vm'
}

/** Only the user re-pairs these, with an access link; Orca pairs managed and cloud servers itself. */
export function isRepairableWithAccessLink(
  environment: Pick<PublicKnownRuntimeEnvironment, 'source' | 'orcadDeployment'>
): boolean {
  return !environment.orcadDeployment && isUserManagedRuntimeEnvironment(environment)
}

/** Who pairs a server that refused this desktop: the user with a link, Orca over SSH, or Orca on Connect. */
export type RuntimePairingRepairRoute = 'access-link' | 'ssh' | 'connect'

export function runtimePairingRepairRoute(
  environment: Pick<PublicKnownRuntimeEnvironment, 'source' | 'orcadDeployment'>
): RuntimePairingRepairRoute {
  if (getOrcadSshDeployment(environment)) {
    return 'ssh'
  }
  return isRepairableWithAccessLink(environment) ? 'access-link' : 'connect'
}

/** Paired by the user with an access link and reached directly: a refusal there is fixed by a new link. Relay keeps Retry. */
export function isDirectUserPairedRuntimeEnvironment(
  environment: Pick<
    PublicKnownRuntimeEnvironment,
    'source' | 'orcadDeployment' | 'endpoints' | 'preferredEndpointId'
  >
): boolean {
  if (runtimePairingRepairRoute(environment) !== 'access-link') {
    return false
  }
  const endpoint =
    environment.endpoints.find((entry) => entry.id === environment.preferredEndpointId) ??
    environment.endpoints[0]
  return endpoint !== undefined && !isRuntimeRelayEndpoint(endpoint.endpoint)
}

export function canRecheckPairedRuntimeOnSend(environment: PublicKnownRuntimeEnvironment): boolean {
  return (
    environment.connectionDependency !== 'ssh-tunnel' &&
    isDirectUserPairedRuntimeEnvironment(environment)
  )
}

/** A WSL distro added as a host; keyed by its deployment record's kind, never by its name. */
export function isWslHostRuntimeEnvironment<
  T extends { orcadDeployment?: OrcadDeploymentLink | null }
>(environment: T): environment is T & { orcadDeployment: OrcadWslDeploymentLink } {
  return environment.orcadDeployment?.kind === 'wsl'
}

/**
 * A server the generic remote-server surfaces list (Settings, status bar, server updates):
 * neither a VM its recipe paired nor a WSL host, which each have their own place.
 */
export function isListedRemoteServer(
  environment: Pick<PublicKnownRuntimeEnvironment, 'source' | 'orcadDeployment'>
): boolean {
  return isUserManagedRuntimeEnvironment(environment) && !isWslHostRuntimeEnvironment(environment)
}

type PreferredEndpointSource = Pick<
  KnownRuntimeEnvironment,
  'name' | 'endpoints' | 'preferredEndpointId' | 'pairedDeviceId'
> & { id?: string }

export function preferredEndpoint(environment: PreferredEndpointSource) {
  const endpoint =
    environment.endpoints.find((entry) => entry.id === environment.preferredEndpointId) ??
    environment.endpoints[0]
  if (!endpoint) {
    throw new Error(`Environment ${environment.name} has no access endpoints`)
  }
  return endpoint
}

export function getPreferredPairedRuntimeConnection(
  environment: PreferredEndpointSource
): PairedRuntimeConnection {
  const endpoint = preferredEndpoint(environment)
  const connection =
    sharedHostConnection(endpoint, environment.pairedDeviceId) ??
    pairedRuntimeConnectionFromOffer({
      endpoint: endpoint.endpoint,
      deviceToken: endpoint.deviceToken,
      publicKeyB64: endpoint.publicKeyB64,
      pairedDeviceId: environment.pairedDeviceId
    })
  // The owner's paired device viewing a teammate's workspace names it on its own connection there.
  const teammateView = pairedTeammateViewAuth(environment.id)
  return teammateView && connection.credential.kind === 'token'
    ? { ...connection, credential: { ...connection.credential, teammateView } }
    : connection
}

export function getPreferredPairingOffer(environment: PreferredEndpointSource): PairingOffer {
  const endpoint = preferredEndpoint(environment)
  return {
    v: PAIRING_OFFER_VERSION,
    endpoint: endpoint.endpoint,
    deviceToken: endpoint.deviceToken,
    publicKeyB64: endpoint.publicKeyB64,
    ...(environment.pairedDeviceId ? { pairedDeviceId: environment.pairedDeviceId } : {})
  }
}

/** The SSH tunnel a server is reached through; only orcadDeployment also grants lifecycle ownership. */
export function getRuntimeSshAccess(
  environment: Pick<KnownRuntimeEnvironment, 'orcadDeployment' | 'sshAccess'>
): RuntimeSshTunnelLink | undefined {
  return getOrcadSshDeployment(environment) ?? environment.sshAccess
}
