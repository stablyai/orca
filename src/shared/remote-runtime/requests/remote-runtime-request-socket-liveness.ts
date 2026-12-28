import type { Socket } from 'node:net'
import WebSocket from 'ws'
import { startRemoteRuntimeSocketLiveness } from '../remote-runtime-socket-liveness'

/** A long poll is silent until it settles, so only pings tell a quiet host from a dead path. Returns stop. */
export function startRemoteRuntimeRequestSocketLiveness(
  ws: WebSocket,
  network: Socket | undefined,
  onDead: () => void
): () => void {
  const { noteActivity, stop } = startRemoteRuntimeSocketLiveness({
    ping: () => {
      if (ws.readyState !== WebSocket.OPEN) {
        return false
      }
      ws.ping()
      // Keep the host reaper alive while its own ping waits behind a large reply frame.
      ws.pong()
      return true
    },
    onDead
  })
  const inbound = ['message', 'ping', 'pong'] as const
  inbound.forEach((event) => ws.on(event, noteActivity))
  // A large reply is one frame, and the host's pongs queue behind it.
  network?.on('data', noteActivity)
  return () => {
    stop()
    inbound.forEach((event) => ws.off(event, noteActivity))
    network?.off('data', noteActivity)
  }
}
