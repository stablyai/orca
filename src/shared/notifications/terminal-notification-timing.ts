/** Delay BEL/completion banners so richer same-burst agent detail can win. */
export const AGENT_TASK_COMPLETE_NOTIFICATION_GRACE_MS = 250
/** Hard cap on waiting for hook detail before dispatching a completion. */
export const AGENT_TASK_COMPLETE_NOTIFICATION_MAX_WAIT_MS = 1500
/** How long a hidden window keeps a host's woken session mirror live: long enough for the resume
 *  inventory and the completion notice's detail wait, after which it parks again. */
export const SESSION_MIRROR_ATTENTION_WAKE_HOLD_MS = 10_000
