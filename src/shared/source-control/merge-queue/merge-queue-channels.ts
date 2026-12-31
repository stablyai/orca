/** Imports nothing: main and the backend load it at startup. */
export const MERGE_QUEUE_CHANNELS = [
  'mergeQueue:read',
  'mergeQueue:jobs',
  'mergeQueue:dismiss'
] as const
