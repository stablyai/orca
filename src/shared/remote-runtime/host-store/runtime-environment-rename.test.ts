import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeTempDirs } from '../../testing/remove-temp-dirs.test-support'
import { encodePairingOffer } from '../pairing/pairing'
import {
  addEnvironmentFromPairingCode,
  markEnvironmentUsed,
  renameEnvironment,
  resolveEnvironment
} from './runtime-environment-store'
import { getEnvironmentStorePath } from './runtime-environment-store-records'

describe('renaming a saved environment', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-rename-'))
  })
  afterEach(() => removeTempDirs([root]))

  function pair(name: string, key: number) {
    return addEnvironmentFromPairingCode(root, {
      name,
      source: 'manual',
      connectionDependency: 'ssh-tunnel',
      now: 10,
      pairingCode: encodePairingOffer({
        v: 2,
        endpoint: 'ws://127.0.0.1:6768',
        publicKeyB64: Buffer.alloc(32, key).toString('base64'),
        deviceToken: 'test-device-token',
        pairedDeviceId: 'paired-desktop'
      })
    })
  }

  it('persists only the new name and timestamp and moves the same pairing in sorted order', async () => {
    const server = await pair('prod', 1)
    await pair('Build', 2)
    await markEnvironmentUsed(root, server.id, { now: 20, runtimeId: 'runtime-prod' })
    const previous = await resolveEnvironment(root, 'prod')
    const renamed = await renameEnvironment(root, 'prod', { name: '  Archive  ', now: 30 })
    expect(renamed).toEqual({ ...previous, name: 'Archive', updatedAt: 30 })
    const saved = JSON.parse(readFileSync(getEnvironmentStorePath(root), 'utf8'))
    expect(saved.environments.map((entry: { name: string }) => entry.name)).toEqual([
      'Archive',
      'Build'
    ])
    expect(await resolveEnvironment(root, 'Archive')).toEqual(renamed)
    await expect(resolveEnvironment(root, 'prod')).rejects.toMatchObject({
      code: 'invalid_argument'
    })
  })

  it('accepts a change to the capitalization of its own name', async () => {
    const server = await pair('prod', 1)
    expect(await renameEnvironment(root, server.id, { name: 'Prod', now: 30 })).toEqual({
      ...server,
      name: 'Prod',
      updatedAt: 30
    })
  })

  it.each(['', '  \t'])('rejects a blank name %j without writing', async (name) => {
    const server = await pair('prod', 1)
    await expect(renameEnvironment(root, server.id, { name })).rejects.toMatchObject({
      name: 'RuntimeEnvironmentStoreError',
      code: 'invalid_argument'
    })
    expect(await resolveEnvironment(root, server.id)).toEqual(server)
  })

  it('rejects another server’s ID as a name and preserves both selectors', async () => {
    const server = await pair('prod', 1)
    const other = await pair('Build', 2)
    await expect(renameEnvironment(root, server.id, { name: other.id })).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    expect(await resolveEnvironment(root, 'prod')).toEqual(server)
    expect(await resolveEnvironment(root, other.id)).toEqual(other)
  })

  it('rejects the normalized name of another pairing without changing either record', async () => {
    const server = await pair('prod', 1)
    const other = await pair('Café', 2)
    await expect(renameEnvironment(root, server.id, { name: 'CAFE\u0301' })).rejects.toMatchObject({
      code: 'invalid_argument',
      pairingFailure: { errorCode: 'nameTaken', errorParams: { name: 'Café' } }
    })
    expect(await resolveEnvironment(root, server.id)).toEqual(server)
    expect(await resolveEnvironment(root, other.id)).toEqual(other)
  })
})
