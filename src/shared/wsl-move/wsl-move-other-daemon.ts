/**
 * A terminal service Orca isn't listing, whose terminals a move can't rule out: a `newer` version's,
 * one also running chats, an `older` one Orca can reconnect to, or one it can't identify.
 */
export type WslMoveOtherDaemon = 'newer' | 'newer-with-chats' | 'older' | 'unknown'
