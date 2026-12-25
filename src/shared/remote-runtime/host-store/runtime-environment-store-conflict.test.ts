import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as SecureFile from '../../secure-storage/secure-file'
import { removeTempDirs } from '../../testing/remove-temp-dirs.test-support'
import { encodePairingOffer } from '../pairing/pairing'
import { runEnvironmentStoreBatch } from './runtime-environment-store-batch'
import { addEnvironmentFromPairingCode } from './runtime-environment-store-operations'
import { getEnvironmentStorePath } from './runtime-environment-store-records'

let otherProcessSaves: (() => void) | undefined
vi.mock('../../secure-storage/secure-file', async (importOriginal) => {
  const actual = await importOriginal<typeof SecureFile>()
  return {
    ...actual,
    writeSecureFile: (...args: Parameters<typeof actual.writeSecureFile>) => {
      otherProcessSaves?.()
      return actual.writeSecureFile(...args)
    }
  }
})

let userDataPath: string
beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-environment-conflict-'))
})
afterEach(async () => {
  otherProcessSaves = undefined
  await removeTempDirs([userDataPath])
})

const readRecords = () =>
  JSON.parse(readFileSync(getEnvironmentStorePath(userDataPath), 'utf8')).environments

function addAlpha() {
  return addEnvironmentFromPairingCode(userDataPath, {
    name: 'Alpha',
    pairingCode: encodePairingOffer({
      v: 2,
      endpoint: 'wss://server.example/runtime',
      publicKeyB64: Buffer.alloc(32, 1).toString('base64'),
      deviceToken: 'device-token'
    }),
    now: 100
  })
}

function markUsedWhileOtherProcessAdds(times: number) {
  const alpha = addAlpha()
  let added = 0
  otherProcessSaves = () => {
    if (added < times) {
      const name = `Other ${++added}`
      const environments = [...readRecords(), { ...alpha, id: name, name }]
      writeFileSync(
        getEnvironmentStorePath(userDataPath),
        JSON.stringify({ version: 1, environments })
      )
    }
  }
  const response = runEnvironmentStoreBatch({
    id: 1,
    servingWsl: false,
    commands: [
      { operation: 'markEnvironmentUsed', args: [userDataPath, alpha.id, { now: 1_000_000 }] }
    ]
  })
  return response.results[0]
}

it('keeps a server another process saved between this read and this publish', () => {
  expect(markUsedWhileOtherProcessAdds(1)).toMatchObject({ ok: true })
  expect(readRecords()).toMatchObject([
    { name: 'Alpha', lastUsedAt: 1_000_000 },
    { name: 'Other 1', lastUsedAt: null }
  ])
})

it('fails without overwriting when every attempt loses the race', () => {
  expect(markUsedWhileOtherProcessAdds(4)).toMatchObject({
    ok: false,
    error: { name: 'RuntimeEnvironmentStoreError', code: 'runtime_error' }
  })
  expect(readRecords()).toMatchObject([
    { name: 'Alpha', lastUsedAt: null },
    { name: 'Other 1' },
    { name: 'Other 2' },
    { name: 'Other 3' },
    { name: 'Other 4' }
  ])
})

it('preserves a replacement pairing when VM cleanup retries a conflicting removal', () => {
  const alpha = addAlpha()
  otherProcessSaves = () => {
    otherProcessSaves = undefined
    writeFileSync(
      getEnvironmentStorePath(userDataPath),
      JSON.stringify({ version: 1, environments: [{ ...alpha, pairingRevision: 105 }] })
    )
  }

  const response = runEnvironmentStoreBatch({
    id: 1,
    servingWsl: false,
    commands: [{ operation: 'removeEnvironment', args: [userDataPath, alpha.id, 100] }]
  })

  expect(response.results[0]).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
  expect(readRecords()).toMatchObject([{ name: 'Alpha', pairingRevision: 105 }])
})
