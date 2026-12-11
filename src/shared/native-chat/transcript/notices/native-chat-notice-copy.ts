// Separate module keeps Zod-free scanner workers from importing native-chat-notice.ts schemas.
export const NATIVE_CHAT_NOTICE_COPY = {
  compaction: 'Context compacted',
  idleCompaction: 'Context compacted while idle',
  contextCleared: 'Context cleared',
  forkedFrom: 'Forked from',
  forkedFromUnknown: 'Forked from another chat',
  plan: 'Plan'
} as const
