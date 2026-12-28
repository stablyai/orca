import type { Socket } from 'node:net'
import WebSocket from 'ws'
import { startRemoteRuntimeSocketLiveness } from '../remote-runtime-socket-liveness'

/** A long poll is silent until it settles, so only pings tell a quiet host from a dead path. Returns stop. */
export function startRemoteRuntimeRequestSocketLiveness(
  ws: WebSocket,
  network: Socket | undefined,
  onDead: () => void,
  onReplyBytes: () => void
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
  // ws reports a finished frame before this socket's own data listener runs, so what is left is the
  // frame still arriving; past the 127 bytes a control frame can take, it is the reply.
  let unfinished = 0
  const onFrame = (data: Buffer): void => {
    noteActivity()
    unfinished -= data.length + (data.length < 126 ? 2 : data.length < 65_536 ? 4 : 10)
  }
  // A large reply is one frame, and the host's pongs queue behind it.
  const onData = (chunk: Buffer): void => {
    noteActivity()
    unfinished += chunk.length
    if (unfinished > 127) {
      onReplyBytes()
    }
  }
  inbound.forEach((event) => ws.on(event, onFrame))
  network?.on('data', onData)
  return () => {
    stop()
    inbound.forEach((event) => ws.off(event, onFrame))
    network?.off('data', onData)
  }
}
