import type WebSocket from 'ws'
import { isLoopbackEndpoint } from '../../network/loopback-address'

/** Four replies of 2 MB at once still arrive within the 15 s a shared call gets. */
const QUICK_BYTES_PER_MS = 600
/** A busy process can stretch any frame this much; a slow link stretches even a small one far more. */
const HICCUP_MS = 40

/** Whether replies arrive quickly here, judged by the time from a frame's first chunk to its last,
 *  which distance alone does not stretch. False until a frame was measured. */
export function measureArrivalSpeed(ws: WebSocket): () => boolean {
  // TLS and SSH tunnels hand over up to 32 KB at once, which hides a smaller frame's spread.
  // Otherwise a few packets are enough, and the host's status reply has them.
  const arrivesInBlocks = ws.url.startsWith('wss:') || isLoopbackEndpoint(ws.url)
  const minMeasuredBytes = arrivesInBlocks ? 65_536 : 4096
  let bytesPerMs = 0
  let chunkAt = 0
  let frameStartedAt: number | undefined
  // Added before ws reads the socket, so a frame's first chunk is timed before the frame is reported.
  ws.once('upgrade', ({ socket }) =>
    socket?.on('data', () => {
      chunkAt = performance.now()
      frameStartedAt ??= chunkAt
    })
  )
  ws.on('message', (data: Buffer) => {
    if (chunkAt && data.length >= minMeasuredBytes) {
      // Unset when the whole frame shared a chunk with the one before it.
      const took = performance.now() - (frameStartedAt ?? chunkAt)
      const measured = data.length / Math.max(1, took - HICCUP_MS)
      // A cold connection starts slowly, so only a third slow frame in a row ends a quick reading.
      bytesPerMs = Math.min(4 * QUICK_BYTES_PER_MS, Math.max(measured, bytesPerMs / 2))
    }
    frameStartedAt = undefined
  })
  return () => bytesPerMs >= QUICK_BYTES_PER_MS
}
