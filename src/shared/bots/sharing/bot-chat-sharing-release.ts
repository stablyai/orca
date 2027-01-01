// Release gate for sharing one chat with teammates. Off, no window offers it or shows a sign of it.
const CHAT_SHARING_RELEASED = false

export function isBotChatSharingReleased(): boolean {
  return CHAT_SHARING_RELEASED
}
