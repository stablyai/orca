// Which clients hold a bot chat open while they show it or have a message unsent there.
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../agent-session/capabilities/agent-session-runtime-capabilities'

/** A desktop or browser client that reports its holds says so in its handshake; one that renders chats
 *  without it (an older build) never holds, so while one is connected nothing counts down. */
export const BOT_CHAT_AUTO_CLOSE_HOLDS_CLIENT_CAPABILITY = 'bots.chat-auto-close-holds.v1' as const

/** A client that shows bot chats but would never hold one open. */
export function clientMissesBotChatHolds(capabilities: readonly string[]): boolean {
  return (
    // Every renderer that draws native chats has said this since chats shipped; the CLI never does.
    capabilities.includes(STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY) &&
    !capabilities.includes(BOT_CHAT_AUTO_CLOSE_HOLDS_CLIENT_CAPABILITY)
  )
}
