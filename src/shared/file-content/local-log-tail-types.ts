export const LOCAL_LOG_TAIL_CHUNK_BYTES = 256 * 1024

export type LocalLogTailReadArgs = {
  filePath: string
  fromByteOffset: number
  expectedIdentity?: string
  /** The `tail` of the previous read: different bytes there now mean the file was rewritten. */
  expectedTail?: string
}

export type LocalLogTailReadResult = {
  contentBase64: string
  nextByteOffset: number
  fileSize: number
  fileIdentity: string
  hasMore: boolean
  reset: boolean
  /** The file's bytes just before `nextByteOffset`, base64; absent on a reset. */
  tail?: string
}

export type LocalLogTailWatchArgs = {
  filePath: string
  subscriptionId: string
}

export type LocalLogTailChangedPayload = {
  subscriptionId: string
  eventType: 'change' | 'rename'
}
