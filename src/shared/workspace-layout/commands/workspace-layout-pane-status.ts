// Derive status from current runtime facts at publish. Losing SSH contact never proves process exit (§1.1).

/** What the PTY registry says of the pane's bound terminal; null when unbound or not registered. */
export type PaneTerminalFact = 'live' | 'exited' | 'unverifiable' | null
