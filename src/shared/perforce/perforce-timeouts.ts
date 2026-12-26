// p4's own limits for its two longest operations; a transport carrying them must wait longer.
export const P4_SUBMIT_TIMEOUT_MS = 10 * 60_000
export const P4_SYNC_TIMEOUT_MS = 30 * 60_000
// Detection runs before every operation and gives each of its p4 calls this long.
export const P4_DETECT_CALL_TIMEOUT_MS = 15_000
// Its longest chain: info and where under p4's own client, again under a remembered one, then clients and info.
export const P4_DETECT_BUDGET_MS = 6 * P4_DETECT_CALL_TIMEOUT_MS
