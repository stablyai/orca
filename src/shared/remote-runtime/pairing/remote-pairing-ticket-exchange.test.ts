import { describe, expect, it } from 'vitest'
import { abortSignalReason } from '../../concurrency/abort-signal-reason'
import type { PairingOffer } from './mobile-relay-pairing-offer'
import { exchangeRemotePairingTicket } from './remote-pairing-ticket-exchange'
import { PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY } from './ticket-exchange-capability'

const OFFER = {
  v: 2,
  endpoint: 'ws://127.0.0.1:1',
  deviceToken: 'pairing-token',
  publicKeyB64: 'not-a-real-key'
} as PairingOffer

describe('exchangeRemotePairingTicket cancellation', () => {
  it('passes the abort signal and throws instead of returning the original code on abort', async () => {
    const controller = new AbortController()
    let seenSignal: AbortSignal | undefined
    const send = ((
      _connection: unknown,
      _method: string,
      _params: unknown,
      _timeoutMs: number,
      _envelope?: unknown,
      _validateStatus?: unknown,
      signal?: AbortSignal
    ): Promise<never> => {
      seenSignal = signal
      return new Promise((_, reject) => {
        signal?.addEventListener('abort', () => reject(abortSignalReason(signal)), { once: true })
      })
    }) as never
    const pending = exchangeRemotePairingTicket({
      pairingCode: 'orca://pair?code=original',
      offer: OFFER,
      hostCapabilities: [PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY],
      send,
      signal: controller.signal
    })
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(seenSignal).toBe(controller.signal)
  })
})
