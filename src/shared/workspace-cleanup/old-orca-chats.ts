export const DELETE_OLD_ORCA_CHATS_REPLY_MS = 10 * 60_000

export type OldOrcaChatsPreview = {
  previewId: string
  chats: number
  bytes: number
  expiresAt: number
}

export type OldOrcaChatsDeletion =
  | { status: 'done'; deleted: number; bytes: number; left: number }
  | { status: 'not-checked'; left: number }
  | { status: 'expired' | 'failed' | 'setting-unknown' | 'still-deleting' | 'reply-unknown' }
