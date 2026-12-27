/** Released apps end streams above this page ↔ shell UTF-8 frame cap; hosts must honor it even when the relay allows more. */
export const MOBILE_BRIDGE_MAX_FRAME_BYTES = 640 * 1024

/** Released mobile shells chunk RPC replies up to this UTF-8 cap before rejecting them as reply-too-large. */
export const MOBILE_BRIDGE_MAX_REPLY_BYTES = 8 * 1024 * 1024

// Reserve headroom above the ~87-byte mobile bridge {v,type,id,seq,payload} event envelope.
const MOBILE_BRIDGE_EVENT_ENVELOPE_RESERVE_BYTES = 4 * 1024

/** Largest stream event payload a host may send a mobile shell once the bridge envelope is added. */
export const MOBILE_BRIDGE_STREAM_EVENT_PAYLOAD_BUDGET_BYTES =
  MOBILE_BRIDGE_MAX_FRAME_BYTES - MOBILE_BRIDGE_EVENT_ENVELOPE_RESERVE_BYTES
