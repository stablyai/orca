import {
  assertExpectedPairingRevision,
  currentPairing
} from './runtime-environment-pairing-replace-guards'
import { parsePairingCode } from '../pairing/pairing'
import type { PairingOffer } from '../pairing/mobile-relay-pairing-offer'
import {
  createEnvironmentFromPairingOffer,
  getPreferredLoopbackRuntimePort,
  getOrcadSshDeployment,
  getPreferredPairingOffer,
  PersistedRuntimeEnvironmentSchema,
  type KnownRuntimeEnvironment,
  type OrcadSshDeploymentLink
} from '../host-catalog/runtime-environments'
import {
  readEnvironmentStore,
  readPersistedEnvironmentStore,
  writeEnvironmentStore
} from './runtime-environment-store-file'
import {
  readEnvironmentStoreRecords,
  RuntimeEnvironmentStoreError
} from './runtime-environment-store-records'
import { invalidateEnvironmentStoreObservation } from './runtime-environment-store-observation'
import {
  readCurrentRuntimeEnvironmentSidecarEntry,
  writeRuntimeEnvironmentSidecarEntry
} from './runtime-environment-sidecar'
import { resolveEnvironmentFromStore } from './runtime-environment-store-operations'
import { findCollidingEnvironmentName } from '../host-catalog/runtime-environment-name-collision'
import { findEnvironmentWithHostKey } from '../host-catalog/runtime-environment-host-key-match'
import { assertRuntimeEnvironmentNotReconciling } from '../host-catalog/runtime-environment-reconciliation-record'

/** Registers a server Orca deployed over SSH and returns it. With `moveSavedServer`, a saved SSH-managed server with the same host key moves to this route instead and is returned with its own id, name and pairing. */
export function addManagedOrcadEnvironment(
  userDataPath: string,
  args: {
    id: string
    name: string
    pairingCode: string
    orcadDeployment: OrcadSshDeploymentLink
    moveSavedServer: boolean
    now?: number
  }
): KnownRuntimeEnvironment {
  const offer = parsePairingCode(args.pairingCode)
  if (!offer) {
    throw new RuntimeEnvironmentStoreError('invalid_argument', 'Invalid managed pairing code.')
  }
  const known = readEnvironmentStore(userDataPath, { recoverBlankStore: true }).environments
  const saved = args.moveSavedServer
    ? findEnvironmentWithHostKey(
        known.filter((entry) => entry.id !== args.id && getOrcadSshDeployment(entry)),
        offer.publicKeyB64
      )
    : undefined
  if (saved) {
    assertRuntimeEnvironmentNotReconciling(saved)
    return moveManagedOrcadSshRoute(userDataPath, saved.id, args.orcadDeployment)
  }
  if (known.some((entry) => entry.id === args.id)) {
    throw new RuntimeEnvironmentStoreError(
      'invalid_argument',
      `A server with id "${args.id}" already exists.`
    )
  }
  const namesake = findCollidingEnvironmentName(known, args.name)
  if (namesake) {
    throw new RuntimeEnvironmentStoreError(
      'invalid_argument',
      `A server named "${namesake.name}" already exists.`
    )
  }
  const environment = createEnvironmentFromPairingOffer({
    id: args.id,
    name: args.name,
    now: args.now ?? Date.now(),
    offer,
    runtimeId: null,
    connectionDependency: 'ssh-tunnel'
  })
  if (getPreferredLoopbackRuntimePort(environment) !== args.orcadDeployment.localPort) {
    throw new RuntimeEnvironmentStoreError(
      'invalid_argument',
      'The managed pairing does not point at its SSH tunnel.'
    )
  }
  const persisted = PersistedRuntimeEnvironmentSchema.parse(environment)
  const environments = [
    ...readPersistedEnvironmentStore(userDataPath, { recoverBlankStore: true }).environments,
    persisted
  ].sort((a, b) => a.name.localeCompare(b.name))
  // Sidecar first: a crash between the writes leaves an ownerless entry the next write prunes,
  // never a registered server that has lost its deployment link.
  writeRuntimeEnvironmentSidecarEntry(userDataPath, environments, persisted, {
    orcadDeployment: args.orcadDeployment
  })
  writeEnvironmentStore(userDataPath, { version: 1, environments })
  const registered = readEnvironmentStore(userDataPath).environments.find(
    (entry) => entry.id === args.id
  )
  if (!registered?.orcadDeployment) {
    throw new RuntimeEnvironmentStoreError(
      'runtime_error',
      'This host’s Orca server was saved without its deployment link.'
    )
  }
  return registered
}

function moveManagedOrcadSshRoute(
  userDataPath: string,
  environmentId: string,
  route: Pick<OrcadSshDeploymentLink, 'sshTargetId' | 'sshTargetGeneration'>
): KnownRuntimeEnvironment {
  const store = readPersistedEnvironmentStore(userDataPath, { recoverBlankStore: true })
  const persisted = resolveEnvironmentFromStore(store, environmentId)
  const entry = readCurrentRuntimeEnvironmentSidecarEntry(userDataPath, persisted)
  const deployment = entry && getOrcadSshDeployment(entry)
  if (!deployment) {
    throw new RuntimeEnvironmentStoreError(
      'invalid_argument',
      'This server is not managed over SSH.'
    )
  }
  const { binding: _binding, ...state } = entry
  writeRuntimeEnvironmentSidecarEntry(userDataPath, store.environments, persisted, {
    ...state,
    orcadDeployment: {
      ...deployment,
      sshTargetId: route.sshTargetId,
      sshTargetGeneration: route.sshTargetGeneration
    }
  })
  return resolveEnvironmentFromStore(readEnvironmentStore(userDataPath), environmentId)
}

/** Remove the persisted server and deployment sidecar only once orcad is proven exited. */
export function removeManagedOrcadEnvironment(
  userDataPath: string,
  environmentId: string,
  expectedPairingRevision?: number
): void {
  const store = readPersistedEnvironmentStore(userDataPath)
  const persisted = resolveEnvironmentFromStore(store, environmentId)
  // Throws before the store write when the entry is unreadable, so its link is never orphaned.
  const current = currentPairing(userDataPath, persisted)
  assertExpectedPairingRevision(current, expectedPairingRevision, environmentId)
  const remaining = store.environments.filter((entry) => entry.id !== persisted.id)
  writeEnvironmentStore(userDataPath, { version: 1, environments: remaining })
  try {
    writeRuntimeEnvironmentSidecarEntry(userDataPath, remaining, persisted, null)
  } catch (error) {
    if (expectedPairingRevision === undefined) {
      throw error
    }
    // VM cleanup still retires a removed server. The next sidecar write prunes orphan links.
    invalidateEnvironmentStoreObservation()
    const latest = readEnvironmentStoreRecords(userDataPath, { requireStoreFile: true })
    const matches = ({ id }: { id: string | undefined }) => id === environmentId
    if (latest.environments.some(matches) || latest.unreadable.some(matches)) {
      throw error
    }
    console.warn('The removed server may have left a deployment link', error)
  }
}

/** Keeps a managed server's pairing current after its orcad changed versions. */
export function refreshManagedOrcadPairing(
  userDataPath: string,
  environmentId: string,
  pairingCode: string,
  now = Date.now()
): KnownRuntimeEnvironment {
  const offer = parsePairingCode(pairingCode)
  if (!offer) {
    throw new RuntimeEnvironmentStoreError('invalid_argument', 'Invalid managed pairing code.')
  }
  return rebindManagedOrcadPairing(userDataPath, environmentId, () => offer, null, now)
}

/** Moves a managed server's tunnel to a new local port, keeping its pairing and identity. */
export function moveManagedOrcadLocalPort(
  userDataPath: string,
  environmentId: string,
  localPort: number,
  now = Date.now()
): KnownRuntimeEnvironment {
  return rebindManagedOrcadPairing(
    userDataPath,
    environmentId,
    (current) => {
      const offer = getPreferredPairingOffer(current)
      const endpoint = new URL(offer.endpoint)
      endpoint.port = String(localPort)
      return { ...offer, endpoint: endpoint.toString() }
    },
    localPort,
    now
  )
}

function rebindManagedOrcadPairing(
  userDataPath: string,
  environmentId: string,
  nextOffer: (current: KnownRuntimeEnvironment) => PairingOffer,
  localPort: number | null,
  now: number
): KnownRuntimeEnvironment {
  const current = resolveEnvironmentFromStore(readEnvironmentStore(userDataPath), environmentId)
  if (!current.orcadDeployment) {
    throw new RuntimeEnvironmentStoreError('invalid_argument', 'This server is not managed.')
  }
  const deployment = getOrcadSshDeployment(current)
  if (!deployment) {
    throw new RuntimeEnvironmentStoreError(
      'invalid_argument',
      'This server is not managed over SSH.'
    )
  }
  const offer = nextOffer(current)
  const nextDeployment = { ...deployment, localPort: localPort ?? deployment.localPort }
  // Unchanged enrolled offers need no rewrite; each rewrite rebinds the sidecar.
  if (samePairing(getPreferredPairingOffer(current), offer)) {
    return current
  }
  const store = readPersistedEnvironmentStore(userDataPath)
  const existing = resolveEnvironmentFromStore(store, environmentId)
  const entry = readCurrentRuntimeEnvironmentSidecarEntry(userDataPath, existing)
  const next = PersistedRuntimeEnvironmentSchema.parse({
    ...createEnvironmentFromPairingOffer({
      id: existing.id,
      name: existing.name,
      now: existing.createdAt,
      offer,
      runtimeId: existing.runtimeId,
      connectionDependency: 'ssh-tunnel'
    }),
    updatedAt: now,
    pairingRevision: Math.max(now, (existing.pairingRevision ?? existing.createdAt) + 1),
    lastUsedAt: existing.lastUsedAt
  })
  if (getPreferredLoopbackRuntimePort(next) !== nextDeployment.localPort) {
    throw new RuntimeEnvironmentStoreError(
      'invalid_argument',
      'The managed pairing does not point at its SSH tunnel.'
    )
  }
  const environments = store.environments.map((candidate) =>
    candidate.id === existing.id ? next : candidate
  )
  const { binding: _binding, ...rest } = entry ?? {}
  // Bind both store states around the write so interruptions preserve the deployment link; read moved ports from the stored endpoint between writes.
  writeRuntimeEnvironmentSidecarEntry(
    userDataPath,
    store.environments,
    existing,
    { ...rest, orcadDeployment: deployment },
    next
  )
  writeEnvironmentStore(userDataPath, { version: 1, environments })
  writeRuntimeEnvironmentSidecarEntry(userDataPath, environments, next, {
    ...rest,
    orcadDeployment: nextDeployment
  })
  return resolveEnvironmentFromStore(readEnvironmentStore(userDataPath), environmentId)
}

function samePairing(left: PairingOffer, right: PairingOffer): boolean {
  return (
    left.endpoint === right.endpoint &&
    left.deviceToken === right.deviceToken &&
    left.publicKeyB64 === right.publicKeyB64 &&
    left.pairedDeviceId === right.pairedDeviceId
  )
}

/** Mark migration before attempting commit so a crash cannot leave rollback to a premigration snapshot enabled. */
export function recordManagedOrcadMigration(
  userDataPath: string,
  environmentId: string,
  at: string
): KnownRuntimeEnvironment {
  const store = readPersistedEnvironmentStore(userDataPath)
  const persisted = resolveEnvironmentFromStore(store, environmentId)
  const entry = readCurrentRuntimeEnvironmentSidecarEntry(userDataPath, persisted)
  if (!entry?.orcadDeployment) {
    throw new RuntimeEnvironmentStoreError('invalid_argument', 'This server is not managed.')
  }
  const { binding: _binding, ...state } = entry
  // Keep the latest migration mark, including delta moves, so older snapshots remain blocked.
  const latest =
    state.orcadMigratedAt && Date.parse(state.orcadMigratedAt) >= Date.parse(at)
      ? state.orcadMigratedAt
      : at
  writeRuntimeEnvironmentSidecarEntry(userDataPath, store.environments, persisted, {
    ...state,
    orcadMigratedAt: latest
  })
  return resolveEnvironmentFromStore(readEnvironmentStore(userDataPath), environmentId)
}
