/** `download`: a user-started transfer that gets its own lane, so it neither starves nor is starved by previews. */
export type RuntimeRpcCallLane = 'download'

// Explicit file downloads pipeline more pages than media/preview reads: at ~65 ms RTT two 512 KiB
// pages in flight cap a 200 MB download near 9 MB/s, four clear 10 MB/s.
export const REMOTE_RUNTIME_DOWNLOAD_CONCURRENCY = 4

// Byte-range reads (media, paged files, downloads) are bulk: a playing video must not hold terminal or workspace slots.
export function isBulkReadRuntimeMethod(method: string): boolean {
  return (
    method === 'files.readChunk' ||
    method === 'files.archiveRead' ||
    method === 'files.readDocPreviewChunk' ||
    method === 'files.readTerminalArtifactChunk' ||
    method === 'agentSessionAttachment.readTextChunk' ||
    method === 'agentSession.readVisualImage'
  )
}
