// Under the policy no way of dialing opens a socket to a server someone pasted a link for; a server
// Orca deployed itself is still dialed.
import { createServer, type AddressInfo, type Server } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  orcaDeployedConnectionFromOffer,
  pairedRuntimeConnectionFromOffer,
  type PairedRuntimeConnection
} from './pairing/paired-runtime-connection'
import { getPreferredPairedRuntimeConnection } from './host-catalog/runtime-environments'
import {
  addEnvironmentFromPairingCode,
  addOrUpdateEnvironmentFromPairingCode,
  updateEnvironmentFromPairingCode
} from './host-store/runtime-environment-store'
import { setRemoteAccessDisabledByPolicy } from './remote-access-policy'
import { sendRemoteRuntimeRequestOnOwnSocket } from './requests/remote-runtime-request-own-socket'
import { sendRemoteRuntimeRequestOnSocket } from './requests/remote-runtime-request-socket'
import { subscribeRemoteRuntimeTransport } from './requests/remote-runtime-subscription-transport'

let server: Server
let dials = 0
let offer: Parameters<typeof pairedRuntimeConnectionFromOffer>[0]

beforeEach(async () => {
  dials = 0
  server = createServer((socket) => {
    dials += 1
    socket.destroy()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a TCP listener's address is an object.
  const { port } = server.address() as AddressInfo
  offer = {
    endpoint: `ws://127.0.0.1:${port}`,
    deviceToken: 'token',
    publicKeyB64: Buffer.alloc(32, 1).toString('base64')
  }
  setRemoteAccessDisabledByPolicy(true)
})

afterEach(async () => {
  setRemoteAccessDisabledByPolicy(false)
  await new Promise((resolve) => server.close(resolve))
})

const ways: [string, (connection: PairedRuntimeConnection) => Promise<unknown>][] = [
  ['a pooled request', (c) => sendRemoteRuntimeRequestOnSocket(c, 'status.get', null, 2_000)],
  ['its own socket', (c) => sendRemoteRuntimeRequestOnOwnSocket(c, 'status.get', null, 2_000)],
  [
    'a subscription',
    (c) =>
      new Promise((_resolve, reject) => {
        subscribeRemoteRuntimeTransport(c, 'status.watch', null, 2_000, {
          onResponse: () => {},
          onError: reject
        }).catch(reject)
      })
  ]
]

it.each(ways)('refuses a pasted server over %s but dials one Orca deployed', async (_way, dial) => {
  await expect(dial(pairedRuntimeConnectionFromOffer(offer))).rejects.toMatchObject({
    code: 'remote_access_disabled',
    message: 'Remote access is disabled by your administrator.'
  })
  expect(dials).toBe(0)

  await expect(dial(orcaDeployedConnectionFromOffer(offer))).rejects.not.toMatchObject({
    code: 'remote_access_disabled'
  })
  expect(dials).toBeGreaterThan(0)
})

it('counts only a saved server with an Orca deployment record as deployed', () => {
  const saved = {
    name: 'Server',
    preferredEndpointId: 'ws',
    endpoints: [{ id: 'ws', kind: 'websocket' as const, label: 'Server', ...offer }]
  }
  expect(getPreferredPairedRuntimeConnection(saved).orcaDeployed).toBeUndefined()
  expect(
    getPreferredPairedRuntimeConnection({
      ...saved,
      orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 2 }
    }).orcaDeployed
  ).toBe(true)
})

it('saves no pasted link', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-remote-access-store-'))
  try {
    const input = { name: 'Server', pairingCode: 'orca://pair?code=x' }
    for (const save of [
      addEnvironmentFromPairingCode(userDataPath, input),
      addOrUpdateEnvironmentFromPairingCode(userDataPath, input),
      updateEnvironmentFromPairingCode(userDataPath, 'Server', input)
    ]) {
      await expect(save).rejects.toThrow('Remote access is disabled by your administrator.')
    }
  } finally {
    rmSync(userDataPath, { recursive: true, force: true })
  }
})
