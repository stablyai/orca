import type {
  PairedE2EEClientHandshake,
  PairedE2EETokenCredential
} from './e2ee/paired-e2ee-client-handshake'
import type { RemoteRuntimeClientError } from './remote-runtime-client-error'
import { toRemoteRuntimeHandshakeError } from './requests/remote-runtime-request-frames'

export type RemoteRuntimeHandshakeState = 'awaiting_ready' | 'awaiting_authenticated' | 'ready'

// Async auth sealing may outlive socket close/replacement; recheck stillAwaiting before send and route sealing/write errors to fail.
export async function sendRemoteRuntimeTokenAuth(args: {
  handshake: PairedE2EEClientHandshake
  credential: PairedE2EETokenCredential
  clientCapabilities: readonly string[]
  stillAwaiting: () => boolean
  send: (frame: string) => void
  fail: (error: RemoteRuntimeClientError) => void
}): Promise<void> {
  try {
    const frame = await args.handshake.sealAuth(args.credential, {
      clientCapabilities: args.clientCapabilities
    })
    if (!args.stillAwaiting()) {
      return
    }
    args.send(frame)
  } catch (error) {
    args.fail(toRemoteRuntimeHandshakeError(error))
  }
}

export function formatRemoteRuntimeCloseMessage(code: number, reason: Buffer): string {
  const suffixParts: string[] = []
  if (code !== 1005 && code !== 1006) {
    suffixParts.push(String(code))
  }
  const reasonText = reason.toString().trim()
  if (reasonText) {
    suffixParts.push(reasonText)
  }
  return suffixParts.length > 0
    ? `Remote Orca runtime closed the connection (${suffixParts.join(': ')}).`
    : 'Remote Orca runtime closed the connection.'
}

export function ignoreSettledRemoteRuntimeSocketError(): void {}
