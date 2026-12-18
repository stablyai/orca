import { describe, expect, it, vi } from 'vitest'
import { abortSignalReason } from '../../concurrency/abort-signal-reason'
import type { PairingOffer } from './mobile-relay-pairing-offer'
import { parsePairingCode } from './pairing'
import { exchangeRemotePairingTicket } from './remote-pairing-ticket-exchange'
import {
  EXCHANGE_PAIRING_TICKET_METHOD,
  PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY
} from './ticket-exchange-capability'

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

  it('returns the replacement once the host accepted it, even if abort lands before sign-in', async () => {
    const controller = new AbortController()
    const onReplacementAccepted = vi.fn()
    let exchangeToken = ''
    let calls = 0
    const send = (async (
      _connection: unknown,
      method: string,
      params: unknown,
      _timeoutMs: number,
      _envelope?: unknown,
      _validateStatus?: unknown,
      signal?: AbortSignal
    ) => {
      calls += 1
      if (method === EXCHANGE_PAIRING_TICKET_METHOD) {
        exchangeToken = (params as { deviceToken: string }).deviceToken
        controller.abort()
        return { ok: true, result: {} }
      }
      if (signal?.aborted) {
        throw abortSignalReason(signal)
      }
      return { ok: true, result: {} }
    }) as never
    const pairingCode = await exchangeRemotePairingTicket({
      pairingCode: 'orca://pair?code=original',
      offer: OFFER,
      hostCapabilities: [PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY],
      send,
      signal: controller.signal,
      onReplacementAccepted
    })

    expect(onReplacementAccepted).toHaveBeenCalledTimes(1)
    expect(calls).toBe(2)
    expect(pairingCode).not.toBe('orca://pair?code=original')
    expect(parsePairingCode(pairingCode)?.deviceToken).toBe(exchangeToken)
  })

  it('keeps the original code and does not commit when the host refuses the proposal', async () => {
    const onReplacementAccepted = vi.fn()
    const send = (async () => ({ ok: false, error: { code: 'refused', message: 'no' } })) as never
    const pairingCode = await exchangeRemotePairingTicket({
      pairingCode: 'orca://pair?code=original',
      offer: OFFER,
      hostCapabilities: [PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY],
      send,
      onReplacementAccepted
    })
    expect(pairingCode).toBe('orca://pair?code=original')
    expect(onReplacementAccepted).not.toHaveBeenCalled()
  })
})
