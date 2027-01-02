// Match desktop and mobile's ten-minute create budget so slow WSL2/SSH creates don't abort at 60s.
export const WORKTREE_CREATE_TIMEOUT_MS = 10 * 60_000

// Allow git worktree selector scans over WSL2/SSH to finish under heavy agent load.
export const WORKTREE_SET_TIMEOUT_MS = 3 * 60_000

// resolvePrBase and resolveMrBase look the review up and may fetch twice, up to 60 s each.
export const REVIEW_START_POINT_REPLY_TIMEOUT_MS = 3 * 60_000
