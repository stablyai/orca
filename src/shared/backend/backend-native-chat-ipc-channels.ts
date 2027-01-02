/** Shared native-chat transcript IPC channel lists owned by the desktop backend. */

export const BACKEND_NATIVE_CHAT_IPC_INVOKE_CHANNELS = [
  'nativeChat:readSession',
  'nativeChat:resolveGrokTranscriptPath',
  'nativeChat:conversationNameFailureOutput'
] as const

export const BACKEND_NATIVE_CHAT_IPC_NOTIFY_CHANNELS = [
  'nativeChat:subscribe',
  'nativeChat:unsubscribe'
] as const

/** Sender-targeted transcript push channels emitted by backend-owned watchers. */
export const BACKEND_NATIVE_CHAT_HOST_SEND_CHANNELS = ['nativeChat:appended'] as const
