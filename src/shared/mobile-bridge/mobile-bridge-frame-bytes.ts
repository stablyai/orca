/** Released apps end streams above this page ↔ shell UTF-8 frame cap; hosts must honor it even when the relay allows more. */
export const MOBILE_BRIDGE_MAX_FRAME_BYTES = 640 * 1024

/** Released mobile shells chunk RPC replies up to this UTF-8 cap before rejecting them as reply-too-large. */
export const MOBILE_BRIDGE_MAX_REPLY_BYTES = 8 * 1024 * 1024
