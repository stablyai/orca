export const CLAUDE_DIALOG_FOOTER_RE = /[Ee]nter to select|[Ee]sc to cancel/

/** Claude's permission dialog: "Claude Code will automatically block this request in 1:59, ...". */
export const CLAUDE_AUTO_BLOCK_COUNTDOWN_RE = /automatically block this request in (\d+):(\d{2})/
