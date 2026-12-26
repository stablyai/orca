import WebSocket from 'ws'
import { startRemoteRuntimeSocketLiveness } from '../remote-runtime-socket-liveness'

/** A long poll is silent until it settles, so only pings tell a quiet host from a dead path. Returns stop. */
export function startRemoteRuntimeRequestSocketLiveness(
  ws: WebSocket,
  onDead: () => void
): () => void {
  const { noteActivity, stop } = startRemoteRuntimeSocketLiveness({
    ping: () => {
      if (ws.readyState !== WebSocket.OPEN) {
        return false
      }
      ws.ping()
      return true
    },
    onDead
  })
  const inbound = ['message', 'ping', 'pong'] as const
  inbound.forEach((event) => ws.on(event, noteActivity))
  return () => {
    stop()
    inbound.forEach((event) => ws.off(event, noteActivity))
  }
}
