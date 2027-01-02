/** How long a ready worker whose agent status is not fresh stays in the strip after its last
 *  change: longer than nearly every worker runs, so only a stale record ages out. */
export const WORKER_DOCK_UNVERIFIED_READY_MS = 24 * 60 * 60_000
/** A launch or stop whose outcome was never seen is fenced off after an hour. */
export const WORKER_DOCK_UNKNOWN_MS = 60 * 60_000
