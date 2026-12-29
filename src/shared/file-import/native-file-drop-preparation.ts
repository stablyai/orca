import type { NativeFileDropRejectedPayload } from './native-file-drop'

export const DRAG_TEMP_COPY_TIMEOUT_MS = 2 * 60 * 1000
export const OS_FILE_DROP_OWNER_ATTRIBUTE = 'data-os-file-drop-owner'

export type DroppedPathConsumer = 'agent' | 'main-reader' | 'local-chat'

export type PrepareDroppedPathsRequest = {
  paths: string[]
  consumer: DroppedPathConsumer
}

export type LocalChatImageRefusalReason = 'missing' | 'permission-denied' | 'over-limit'

export type StoreLocalChatImageResult =
  | { ok: true; path: string }
  | { ok: false; reason: LocalChatImageRefusalReason | 'failed' }
  /** Its folder in `distro` is offline: Orca opens nothing there from Windows. */
  | { ok: false; reason: 'wsl-offline'; distro: string }

export type PreparedDroppedPaths = {
  paths: string[]
  failures: NativeFileDropRejectedPayload[]
  /** Local chat image paths already validated and stored during drop preparation. */
  storedChatImagePaths?: string[]
}
