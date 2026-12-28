import type { RuntimeRpcFailure } from '../rpc/runtime-rpc-envelope'

/** `unauthorized` alone may be temporary: a WSL host's own, until its computer repairs the pairing.
 *  This one is settled: the computer refuses this client until the user pairs again. */
export function relayedPairingRefusal(message: string): RuntimeRpcFailure['error'] {
  return { code: 'unauthorized', message, data: { relayedPairingRefused: true } }
}

export function isRelayedPairingRefusal({ code, data }: RuntimeRpcFailure['error']): boolean {
  return (
    code === 'unauthorized' &&
    typeof data === 'object' &&
    data !== null &&
    'relayedPairingRefused' in data &&
    data.relayedPairingRefused === true
  )
}
