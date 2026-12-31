export const TERMINAL_SCROLLBACK_SESSION_BUFFER_BYTE_LIMIT = 512 * 1024
export const TERMINAL_SCROLLBACK_REPLAY_BYTE_LIMIT = 512 * 1024
export const TERMINAL_SCROLLBACK_STORE_BYTE_LIMIT = 5 * 1024 * 1024
// Multi-MB restore payloads retain only a tail; cap spawn-path parsing to the relevant suffix.
export const MAX_RESTORE_TAIL_SEED_CHARS = 256 * 1024
