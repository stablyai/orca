import { afterEach, expect, it } from 'vitest'
import { exchangeRemotePairingTicket } from './remote-pairing-ticket-exchange'
import { resolveDialEndpoint, setDialEndpointResolver } from './remote-runtime-dial-endpoint'
import { PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY } from './ticket-exchange-capability'

afterEach(() => setDialEndpointResolver(null))

it('swaps the token where the link points, not at a preferred address that may be down', async () => {
  setDialEndpointResolver(() => 'ws://192.168.1.20:6768')
  const dialed: string[] = []
  await exchangeRemotePairingTicket({
    offer: { v: 2, endpoint: 'wss://orca.example.com', deviceToken: 'link', publicKeyB64: 'key' },
    hostCapabilities: [PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY],
    saveExchanged: async () => 'saved',
    send: async (connection) => {
      dialed.push(resolveDialEndpoint(connection))
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the exchange passes the result to saveExchanged, which ignores it.
      return { id: 'request', ok: true, result: null as never, _meta: { runtimeId: 'runtime' } }
    }
  })
  expect(dialed).toEqual(['wss://orca.example.com', 'wss://orca.example.com'])
})
