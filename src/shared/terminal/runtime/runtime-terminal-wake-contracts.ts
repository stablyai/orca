import type {
  RuntimeTerminalListResult,
  RuntimeTerminalSummary
} from './runtime-terminal-contracts'

/** not-started: a saved pane with no process yet, as after a restart, until it is opened or woken;
 *  sleeping: Agent Sleep stopped its agent, which answers as idle. */
export type RuntimeTerminalPaneState = 'live' | 'sleeping' | 'not-started' | 'exited'

/** One pane `terminal wake` was asked to start; `terminal` is the handle to use from now on. */
export type RuntimeTerminalWakeOutcome = {
  handle: string
  outcome: 'woken' | 'already-live'
  terminal: string
}

export type RuntimeTerminalWake = {
  results: (RuntimeTerminalWakeOutcome | { handle: string; outcome: 'failed'; error: string })[]
}

/** A listed terminal; hosts older than these fields omit them and list live terminals only. */
export type RuntimeListedTerminal = RuntimeTerminalSummary & {
  state?: RuntimeTerminalPaneState
  /** The agent conversation the pane resumes when it starts or wakes, when one is recorded. */
  resumeSession?: { agent: string; id: string }
}

export type RuntimeTerminalListing = Omit<RuntimeTerminalListResult, 'terminals'> & {
  terminals: RuntimeListedTerminal[]
}
