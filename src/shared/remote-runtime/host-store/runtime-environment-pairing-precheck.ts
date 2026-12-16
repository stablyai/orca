import { randomUUID } from 'node:crypto'
import {
  createEnvironmentFromPairingOffer,
  type RuntimeEnvironmentSource
} from '../host-catalog/runtime-environments'
import { findCollidingEnvironmentName } from '../host-catalog/runtime-environment-name-collision'
import {
  findEnvironmentWithHostKey,
  savedHostKeySpelling
} from '../host-catalog/runtime-environment-host-key-match'
import {
  assertNoIndependentSshAccess,
  assertPairingReplaceableByAdd
} from './runtime-environment-pairing-replace-guards'
import { readEnvironmentStoreRecords } from './runtime-environment-registry'
import {
  getPairingConnectionDependency,
  resolveEnvironmentFromStore
} from './runtime-environment-selection'
import {
  listEnvironments,
  parseRemotePairingCode,
  resolveEnvironment
} from './runtime-environment-store'
import { remoteServerPairingStoreError } from './runtime-environment-store-records'

export type AddEnvironmentPrecheckArgs = {
  name: string
  pairingCode: string
  now?: number
  source?: RuntimeEnvironmentSource
  connectionDependency?: 'ssh-tunnel'
  runtimeId?: string
}

/** Validates local store preconditions before exchanging a single-use pairing ticket for Add. */
export async function assertCanAddEnvironmentFromPairingCode(
  userDataPath: string,
  args: AddEnvironmentPrecheckArgs,
  options: { refreshSameServer?: boolean } = {}
): Promise<void> {
  const offer = await parseRemotePairingCode(userDataPath, args.pairingCode)
  const now = args.now ?? Date.now()
  const records = await readEnvironmentStoreRecords(userDataPath, { recoverBlankStore: true })
  const environments = [...records.environments].sort((a, b) => a.name.localeCompare(b.name))
  const samePersisted = findEnvironmentWithHostKey(environments, offer.publicKeyB64)
  const samePaired =
    samePersisted &&
    (await listEnvironments(userDataPath)).find((entry) => entry.id === samePersisted.id)
  if (samePersisted && !samePaired) {
    throw remoteServerPairingStoreError('alreadyPairedUnreadable', { name: samePersisted.name })
  }
  if (samePersisted && samePaired) {
    assertPairingReplaceableByAdd(samePaired, args.source, options.refreshSameServer ?? false)
    const sameSpelling = { ...offer, publicKeyB64: savedHostKeySpelling(samePaired, offer) }
    createEnvironmentFromPairingOffer({
      id: samePersisted.id,
      name: samePersisted.name,
      now: samePersisted.createdAt,
      offer: sameSpelling,
      runtimeId: args.runtimeId ?? samePersisted.runtimeId,
      ...(samePersisted.source ? { source: samePersisted.source } : {}),
      ...getPairingConnectionDependency(args.connectionDependency, sameSpelling)
    })
    return
  }
  const existing = findCollidingEnvironmentName(environments, args.name)
  if (existing) {
    throw remoteServerPairingStoreError('nameTaken', { name: existing.name })
  }
  createEnvironmentFromPairingOffer({
    id: randomUUID(),
    name: args.name,
    now,
    offer,
    runtimeId: null,
    ...(args.source ? { source: args.source } : {}),
    ...getPairingConnectionDependency(args.connectionDependency, offer)
  })
}

/** Validates local store preconditions before exchanging a single-use pairing ticket for Repair. */
export async function assertCanUpdateEnvironmentFromPairingCode(
  userDataPath: string,
  selector: string,
  args: { pairingCode: string; now?: number; runtimeId?: string }
): Promise<void> {
  const offer = await parseRemotePairingCode(userDataPath, args.pairingCode)
  const current = await resolveEnvironment(userDataPath, selector)
  assertNoIndependentSshAccess(current)
  const records = await readEnvironmentStoreRecords(userDataPath)
  const existing = resolveEnvironmentFromStore({ environments: records.environments }, selector)
  createEnvironmentFromPairingOffer({
    id: existing.id,
    name: existing.name,
    now: existing.createdAt,
    offer,
    runtimeId: args.runtimeId ?? existing.runtimeId,
    ...(existing.source ? { source: existing.source } : {}),
    ...getPairingConnectionDependency(current.connectionDependency, offer)
  })
}
