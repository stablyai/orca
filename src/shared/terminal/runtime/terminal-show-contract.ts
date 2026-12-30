import type {
  RuntimeTerminalSummary,
  RuntimeTerminalInteractiveWait
} from './runtime-terminal-contracts'
import type { RuntimeTerminalShellLifecycle } from '../../terminal-shell-lifecycle'

export type RuntimeTerminalShow = RuntimeTerminalSummary & {
  /** Opt-in live observation; absent on older runtimes means unknown. */
  shellLifecycle?: RuntimeTerminalShellLifecycle
  paneRuntimeId: number
  ptyId: string | null
  rendererGraphEpoch: number
  /** Null means evaluated with no wait; absent means not evaluated. */
  agentWait?: RuntimeTerminalInteractiveWait | null
}
