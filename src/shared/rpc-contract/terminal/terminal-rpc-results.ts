import type { ClaudeAgentViewResult } from '../../agent-hook-listener/providers/claude/view/claude-agent-view-constants'
import type { OrcaSessionAddress } from '../../agent-session/identity/orca-session-address'
import type { RuntimeCreateAgentSessionResult } from '../../agent-session/lifecycle/operations/agent-session-host-authority'
import type { TerminalKittyFileResult } from '../../terminal/images/terminal-kitty-file'
import type { TerminalProcessInspection } from '../../terminal/pty/lifecycle/terminal-process-inspection'
import type {
  RuntimeTerminalAgentStatus,
  RuntimeTerminalClose,
  RuntimeTerminalFocus,
  RuntimeTerminalListResultWithoutPreview,
  RuntimeTerminalResolvePane,
  RuntimeTerminalWait
} from '../../terminal/runtime/runtime-terminal-contracts'
import type { RuntimeTerminalSend } from '../../terminal/runtime/runtime-terminal-send-contract'
import type { WindowTabCreateReply } from './window-tab-start-params'

export type ExactTerminalStopResult = {
  stoppedPtyIds?: string[]
  livePtyIds?: string[]
  postStopVerified?: boolean
  postStopFailure?: string
}

export type TerminalRpcResults = {
  'terminal.agentId': { orcaSessionId: OrcaSessionAddress | null }
  'terminal.agentStatus': { agentStatus: RuntimeTerminalAgentStatus }
  'terminal.close': { close: RuntimeTerminalClose }
  'terminal.create': WindowTabCreateReply & { frameSeq?: number }
  'terminal.createAgentSession': RuntimeCreateAgentSessionResult
  'terminal.focus': { focus: RuntimeTerminalFocus }
  'terminal.inferCodexQuestionSkip': { applied: boolean }
  'terminal.inspectProcess': { process: TerminalProcessInspection }
  'terminal.isRunningAgent': { isRunningAgent: boolean }
  'terminal.list': RuntimeTerminalListResultWithoutPreview
  'terminal.readKittyFile': TerminalKittyFileResult
  'terminal.resolvePane': {
    terminal: RuntimeTerminalResolvePane
    /** Only when asked with a `conversationId`; older hosts never send it. */
    conversationCameFromPane?: boolean
  }
  'terminal.restoreFit': { restored: boolean }
  'terminal.send': { send: RuntimeTerminalSend }
  'terminal.stopExact': ExactTerminalStopResult
  'terminal.submitInput': { input: string }
  'terminal.viewClaudeAgent': { view: ClaudeAgentViewResult }
  'terminal.wait': { wait: RuntimeTerminalWait }
}
