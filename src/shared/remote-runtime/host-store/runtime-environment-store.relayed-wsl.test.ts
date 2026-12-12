// @orca-isolated-worker -- uses inline environment store and closes process-wide store owner.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getPreferredPairedRuntimeConnection } from '../host-catalog/runtime-environments'
import { encodePairingOffer } from '../pairing/pairing'
import { toRelayedWslHostEnvironmentId } from '../relay/relayed-wsl-host-id'
import { removeTempDirs } from '../../testing/remove-temp-dirs.test-support'
import { addEnvironmentFromPairingCode, resolveEnvironment } from './runtime-environment-store'
import { clearEnvironmentListCache } from './runtime-environment-store-list-cache'
import {
  closeEnvironmentStore,
  useInlineEnvironmentStoreForCli as placeInlineEnvironmentStore
} from './runtime-environment-store-worker-client'

function createPairingCode(seed: string): string {
  return encodePairingOffer({
    v: 2,
    endpoint: `wss://${seed}.example/runtime`,
    publicKeyB64: Buffer.alloc(32, seed).toString('base64'),
    deviceToken: `token-${seed}`
  })
}

placeInlineEnvironmentStore()

describe('resolveEnvironment relayed WSL hosts', () => {
  const tempDirs: string[] = []
  let userDataPath: string

  beforeEach(() => {
    clearEnvironmentListCache()
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-relayed-wsl-resolve-'))
    tempDirs.push(userDataPath)
  })

  afterEach(async () => {
    clearEnvironmentListCache()
    await removeTempDirs(tempDirs.splice(0))
  })

  afterAll(async () => {
    await closeEnvironmentStore()
  })

  it('dials the paired connection but keeps the relayed id as the WSL target', async () => {
    const paired = await addEnvironmentFromPairingCode(userDataPath, {
      name: 'Windows desktop',
      pairingCode: createPairingCode('paired-1')
    })
    const relayedId = toRelayedWslHostEnvironmentId({
      pairedEnvironmentId: paired.id,
      hostEnvironmentId: 'wsl:ubuntu'
    })

    const resolved = await resolveEnvironment(userDataPath, relayedId)
    const pairedConnection = getPreferredPairedRuntimeConnection(paired)
    const resolvedConnection = getPreferredPairedRuntimeConnection(resolved)

    expect(resolved.id).toBe(relayedId)
    expect(resolvedConnection.endpoint).toBe(pairedConnection.endpoint)
    expect(resolvedConnection.hostPublicKeyB64).toBe(pairedConnection.hostPublicKeyB64)
  })

  it('does not resolve a relayed id whose paired machine is unknown', async () => {
    const relayedId = toRelayedWslHostEnvironmentId({
      pairedEnvironmentId: 'missing-machine',
      hostEnvironmentId: 'wsl:ubuntu'
    })
    await expect(resolveEnvironment(userDataPath, relayedId)).rejects.toThrow(/Unknown environment/)
  })
})
