import {
  getPairingConnectionDependency,
  resolveEnvironmentFromStore
} from './runtime-environment-selection'
export { getPairingConnectionDependency, resolveEnvironmentFromStore }
import { isHostPlatform } from '../../execution-host/host-platform-label'
import { randomUUID } from 'node:crypto'
import { parsePairingCode } from '../pairing/pairing'
import type { PairingOffer } from '../pairing/mobile-relay-pairing-offer'
import { isProfileRuntimePublicKey } from './runtime-e2ee-keypair-file'
import {
  createEnvironmentFromPairingOffer,
  getPreferredPairingOffer,
  type KnownRuntimeEnvironment,
  preferredEndpoint,
  type RuntimeEnvironmentSource
} from '../host-catalog/runtime-environments'
import {
  readEnvironmentStore,
  readEnvironmentStoreSelection,
  readPersistedEnvironmentStore,
  writeEnvironmentStore
} from './runtime-environment-store-file'
import {
  RuntimeEnvironmentStoreError,
  remoteServerPairingStoreError
} from './runtime-environment-store-records'
import { writeRuntimeEnvironmentSidecarEntry } from './runtime-environment-sidecar'
import { findCollidingEnvironmentName } from '../host-catalog/runtime-environment-name-collision'
import {
  findEnvironmentWithHostKey,
  savedHostKeySpelling
} from '../host-catalog/runtime-environment-host-key-match'
import {
  assertExpectedPairingRevision,
  currentPairing,
  assertNoIndependentSshAccess,
  assertPairingReplaceableByAdd
} from './runtime-environment-pairing-replace-guards'
import {
  isInstallationClearOnly,
  LAST_USED_PERSIST_INTERVAL_MS
} from './runtime-environment-used-throttle'

export function listEnvironments(
  userDataPath: string,
  options: Parameters<typeof readEnvironmentStore>[1] = {}
): KnownRuntimeEnvironment[] {
  return readEnvironmentStore(userDataPath, options).environments
}

export type AddEnvironmentArgs = {
  name: string
  pairingCode: string
  now?: number
  source?: RuntimeEnvironmentSource
  connectionDependency?: 'ssh-tunnel'
  hostPlatform?: NodeJS.Platform
  /** Recorded only when the code turns out to be for an already saved server. */
  runtimeId?: string
  /** A VM runtime must reserve the saved host ID before registration. */
  reservedEnvironmentId?: string
}

export type AddEnvironmentOutcome = {
  environment: KnownRuntimeEnvironment
  /** The code was for a saved server, whose pairing it replaced instead of adding a second entry. */
  updatedExisting: boolean
}

/** Reject duplicate host keys: two saved entries publish identical workspaces and make writes ambiguous. */
export function addEnvironmentFromPairingCode(
  userDataPath: string,
  args: AddEnvironmentArgs
): KnownRuntimeEnvironment {
  return saveEnvironmentFromPairingCode(userDataPath, args, false).environment
}

/** Refresh in place only for a code the host just accepted; open app streams keep the old pairing until they reconnect. */
export function addOrUpdateEnvironmentFromPairingCode(
  userDataPath: string,
  args: AddEnvironmentArgs
): AddEnvironmentOutcome {
  return saveEnvironmentFromPairingCode(userDataPath, args, true)
}

function saveEnvironmentFromPairingCode(
  userDataPath: string,
  args: AddEnvironmentArgs,
  refreshSameServer: boolean
): AddEnvironmentOutcome {
  const offer = parseRemotePairingCode(userDataPath, args.pairingCode)
  const now = args.now ?? Date.now()
  const store = readPersistedEnvironmentStore(userDataPath, { recoverBlankStore: true })
  const samePersisted = findEnvironmentWithHostKey(store.environments, offer.publicKeyB64)
  // Why the overlaid entry: SSH access or a deployment lives only there, and the guard reads it.
  const samePaired =
    samePersisted &&
    readEnvironmentStore(userDataPath).environments.find((entry) => entry.id === samePersisted.id)
  if (samePersisted && !samePaired) {
    throw remoteServerPairingStoreError('alreadyPairedUnreadable', { name: samePersisted.name })
  }
  if (samePaired) {
    assertPairingReplaceableByAdd(samePaired, args.source, refreshSameServer)
    const sameSpelling = { ...offer, publicKeyB64: savedHostKeySpelling(samePaired, offer) }
    const environment = replaceEnvironmentPairing(userDataPath, samePaired.id, sameSpelling, {
      now,
      runtimeId: args.runtimeId,
      hostPlatform: args.hostPlatform,
      // A caller that can't tell (the CLI) keeps a tunnel pairing's dependency while the code stays loopback.
      connectionDependency: args.connectionDependency ?? samePaired.connectionDependency
    })
    return { environment, updatedExisting: true }
  }
  const existing = findCollidingEnvironmentName(store.environments, args.name)
  if (existing) {
    throw remoteServerPairingStoreError('nameTaken', { name: existing.name })
  }
  if (store.environments.some((entry) => entry.id === args.reservedEnvironmentId)) {
    throw new RuntimeEnvironmentStoreError('invalid_argument', 'Environment ID is already saved.')
  }
  const environment = createEnvironmentFromPairingOffer({
    id: args.reservedEnvironmentId ?? randomUUID(),
    name: args.name,
    now,
    offer,
    runtimeId: null,
    hostPlatform: args.hostPlatform,
    ...(args.source ? { source: args.source } : {}),
    ...getPairingConnectionDependency(args.connectionDependency, offer)
  })
  const next = {
    version: 1 as const,
    environments: [...store.environments, environment].sort((a, b) => a.name.localeCompare(b.name))
  }
  writeEnvironmentStore(userDataPath, next)
  return { environment, updatedExisting: false }
}

export function parseRemotePairingCode(userDataPath: string, pairingCode: string): PairingOffer {
  const offer = parsePairingCode(pairingCode)
  if (!offer) {
    throw remoteServerPairingStoreError('invalidPairingCode')
  }
  // Why the key, not the address: a loopback or LAN address proves nothing either way.
  if (isProfileRuntimePublicKey(userDataPath, offer.publicKeyB64)) {
    throw remoteServerPairingStoreError('selfPairingCode')
  }
  return offer
}

export function removeEnvironment(
  userDataPath: string,
  selector: string,
  expectedPairingRevision?: number
): KnownRuntimeEnvironment {
  const environment = resolveEnvironmentFromStore(readEnvironmentStore(userDataPath), selector)
  assertNoIndependentSshAccess(environment)
  const store = readPersistedEnvironmentStore(userDataPath)
  const persisted = resolveEnvironmentFromStore(store, `id:${environment.id}`)
  const current = currentPairing(userDataPath, persisted)
  assertNoIndependentSshAccess(current)
  assertExpectedPairingRevision(current, expectedPairingRevision, selector)
  const remaining = store.environments.filter((entry) => entry.id !== environment.id)
  writeEnvironmentStore(userDataPath, { version: 1, environments: remaining })
  // A leftover entry would read as stale anyway; dropping it keeps the sidecar from growing.
  writeRuntimeEnvironmentSidecarEntry(userDataPath, remaining, persisted, null)
  return environment
}

export function updateEnvironmentFromPairingCode(
  userDataPath: string,
  selector: string,
  args: {
    pairingCode: string
    now?: number
    runtimeId?: string
    hostPlatform?: NodeJS.Platform
    expectedPairingRevision?: number
  }
): KnownRuntimeEnvironment {
  const offer = parseRemotePairingCode(userDataPath, args.pairingCode)
  const current = resolveEnvironmentFromStore(readEnvironmentStore(userDataPath), selector)
  assertNoIndependentSshAccess(current)
  return replaceEnvironmentPairing(userDataPath, selector, offer, {
    now: args.now ?? Date.now(),
    runtimeId: args.runtimeId,
    hostPlatform: args.hostPlatform,
    connectionDependency: current.connectionDependency,
    expectedPairingRevision: args.expectedPairingRevision
  })
}

/** Swaps a saved server's pairing in place, keeping its id, name and history. */
export function replaceEnvironmentPairing(
  userDataPath: string,
  selector: string,
  offer: PairingOffer,
  args: {
    now: number
    runtimeId?: string
    hostPlatform?: NodeJS.Platform
    connectionDependency?: 'ssh-tunnel'
    expectedPairingRevision?: number
  }
): KnownRuntimeEnvironment {
  const store = readPersistedEnvironmentStore(userDataPath)
  const existing = resolveEnvironmentFromStore(store, selector)
  const previousPairingRevision = existing.pairingRevision ?? existing.createdAt
  assertExpectedPairingRevision(existing, args.expectedPairingRevision)
  const environment = createEnvironmentFromPairingOffer({
    id: existing.id,
    name: existing.name,
    now: existing.createdAt,
    offer,
    runtimeId: args.runtimeId ?? existing.runtimeId,
    hostPlatform:
      args.hostPlatform ?? findEnvironmentWithHostKey([existing], offer.publicKeyB64)?.hostPlatform,
    ...(existing.source ? { source: existing.source } : {}),
    ...getPairingConnectionDependency(args.connectionDependency, offer)
  })
  const next = {
    ...environment,
    createdAt: existing.createdAt,
    updatedAt: args.now,
    pairingRevision: Math.max(args.now, previousPairingRevision + 1),
    lastUsedAt: existing.lastUsedAt
  }
  writeEnvironmentStore(userDataPath, {
    version: 1,
    environments: store.environments
      .map((entry) => (entry.id === existing.id ? next : entry))
      .sort((a, b) => a.name.localeCompare(b.name))
  })
  return next
}

export function resolveEnvironment(
  userDataPath: string,
  selector: string
): KnownRuntimeEnvironment {
  return readEnvironmentStoreSelection(userDataPath, {}, (store) =>
    resolveEnvironmentFromStore(store, selector)
  )
}

export function resolveEnvironmentPairingOffer(
  userDataPath: string,
  selector: string
): PairingOffer {
  return getPreferredPairingOffer(resolveEnvironment(userDataPath, selector))
}

export function markEnvironmentUsed(
  userDataPath: string,
  selector: string,
  args: {
    runtimeId?: string | null
    hostPlatform?: NodeJS.Platform
    /** Recorded only with `pairingDeviceToken`, and only while that token is still the saved one. */
    pairedDeviceId?: string
    /** Recorded or cleared (`null`) only with `pairingDeviceToken`, while that token is still saved. */
    installationId?: string | null
    /** The token the reply was authenticated with; identity from any other pairing is ignored. */
    pairingDeviceToken?: string
    now?: number
  } = {}
): void {
  const store = readPersistedEnvironmentStore(userDataPath)
  const environment = resolveEnvironmentFromStore(store, selector)
  const now = args.now ?? Date.now()
  // Ignore identity from replies racing a re-pair; attaching the old device to the new token breaks subsequent checks.
  const fromSavedPairing =
    args.pairingDeviceToken === undefined ||
    preferredEndpoint(environment).deviceToken === args.pairingDeviceToken
  const tokenized = fromSavedPairing && args.pairingDeviceToken !== undefined
  const runtimeIdChanged =
    fromSavedPairing && args.runtimeId != null && args.runtimeId !== environment.runtimeId
  const platformChanged =
    tokenized && isHostPlatform(args.hostPlatform) && args.hostPlatform !== environment.hostPlatform
  const pairedDeviceIdChanged =
    tokenized && args.pairedDeviceId != null && args.pairedDeviceId !== environment.pairedDeviceId
  const nextInstallationId =
    !tokenized || args.installationId === undefined
      ? environment.installationId
      : args.installationId === null
        ? undefined
        : args.installationId.trim() || environment.installationId
  const installationIdChanged = nextInstallationId !== environment.installationId
  const clearOnly = isInstallationClearOnly(args)
  const lastUsedIsFresh =
    environment.lastUsedAt != null &&
    now >= environment.lastUsedAt &&
    now - environment.lastUsedAt < LAST_USED_PERSIST_INTERVAL_MS
  const metadataChanged =
    runtimeIdChanged || pairedDeviceIdChanged || installationIdChanged || platformChanged
  if (!metadataChanged && (clearOnly || lastUsedIsFresh)) {
    return
  }
  if (runtimeIdChanged || pairedDeviceIdChanged) {
    const current = resolveEnvironmentFromStore(readEnvironmentStore(userDataPath), environment.id)
    // orcad mints a runtimeId per start; only a pending link must keep the runtime it verifies.
    const intent = current.pendingSshAccessOperation
    if (intent?.operation === 'link' || (pairedDeviceIdChanged && (current.sshAccess || intent))) {
      throw new RuntimeEnvironmentStoreError(
        'invalid_argument',
        'SSH access operation cannot change the paired runtime identity.'
      )
    }
  }
  const next = store.environments.map((entry) => {
    if (entry.id !== environment.id) {
      return entry
    }
    const { installationId: _prevInstallationId, ...base } = entry
    return {
      ...base,
      runtimeId: (runtimeIdChanged ? args.runtimeId : null) ?? entry.runtimeId,
      ...(platformChanged ? { hostPlatform: args.hostPlatform } : {}),
      ...(pairedDeviceIdChanged && args.pairedDeviceId
        ? { pairedDeviceId: args.pairedDeviceId }
        : {}),
      ...(nextInstallationId !== undefined ? { installationId: nextInstallationId } : {}),
      ...(clearOnly ? {} : { lastUsedAt: now, updatedAt: now })
    }
  })
  writeEnvironmentStore(userDataPath, { version: 1, environments: next })
}
