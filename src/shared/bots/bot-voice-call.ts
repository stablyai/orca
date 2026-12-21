// `orca bot call`: a bot's chat rings its owner in Orca; Accept opens the chat on a voice call.

export const BOT_INCOMING_CALL_CHANNEL = 'bots:incomingCall'
/** Once a call is answered anywhere, or missed, every window stops ringing it. */
export const BOT_CALL_ENDED_CHANNEL = 'bots:callEnded'
/** An accepted call starts in the one window that shows its chat, whichever window accepted it. */
export const BOT_CALL_START_CHANNEL = 'bots:startCall'

export type BotCallStart = { sessionId: string; greeting?: string }

/** How long a call rings before it counts as missed. */
export const BOT_CALL_RING_MS = 45_000

/** The shortest gap between two rings from one bot, so a looping bot can't keep ringing. */
export const BOT_CALL_MIN_INTERVAL_MS = 60_000

export type BotCallOutcome = 'accepted' | 'declined' | 'missed'

export type BotIncomingCall = {
  callId: string
  botId: string
  botName: string
  botAvatar: string | null
  sessionId: string
  message?: string
  /** The bot's home workspace: the window relay drops a ring that names a teammate's. */
  worktreeId?: string
}

/** The ring's end, broadcast so every window stops ringing it. */
export type BotCallEnded = { callId: string; worktreeId?: string }
