import type { ClaudeAgentViewResult } from '../../agent-hook-listener/providers/claude/view/claude-agent-view-constants'
import type { OrcaSessionAddress } from '../../agent-session/identity/orca-session-address'
import type {
  RuntimeCreateAgentSessionResult,
  RuntimeEnsureAgentSessionResult
} from '../../agent-session/lifecycle/operations/agent-session-host-authority'
import type { TerminalKittyFileResult } from '../../terminal/images/terminal-kitty-file'
import type { TerminalProcessInspection } from '../../terminal/pty/lifecycle/terminal-process-inspection'
import type {
  RuntimeTerminalAgentStatus,
  RuntimeTerminalClose,
  RuntimeTerminalFocus,
  RuntimeTerminalListResult,
  RuntimeTerminalListResultWithoutPreview,
  RuntimeTerminalRead,
  RuntimeTerminalRename,
  RuntimeTerminalResolvePane,
  RuntimeTerminalSetPaneTitle,
  RuntimeTerminalShow,
  RuntimeTerminalSplit,
  RuntimeTerminalWait,
  RuntimeWorktreeTerminalCloseResult
} from '../../terminal/runtime/runtime-terminal-contracts'
import type { RuntimeTerminalSend } from '../../terminal/runtime/runtime-terminal-send-contract'
import type { CustomCliLaunchPublicTerminal } from '../../agent-launch/custom-cli-agents'
import type { RuntimeTerminalReveal } from '../../workspace-layout/terminal-surfaces/terminal-pane-reveal'
import type { WindowTabCreateReply } from './window-tab-start-params'
import type { ChatAgentWatchdogState } from '../../native-chat/agent-presence/chat-agent-watchdog-policy'
import type { PaneAgentRestartResult } from '../../native-chat/agent-presence/pane-agent-restart-contract'

export type ExactTerminalStopResult = {
  stoppedPtyIds?: string[]
  livePtyIds?: string[]
  postStopVerified?: boolean
  postStopFailure?: string
}

export type TerminalRpcResults = {
  'customAgent.list': {
    customAcpAgents: { id: string; name: string }[]
    customCliAgents: { id: string; name: string }[]
    remote: boolean
  }
  'customAcpAgent.launch': {
    sessionId: string
    handle: string
    tabId: string
    worktreeId: string
    customAgentId: string
    customAgentName: string
    promptDelivered?: boolean
    warning?: string
  }
  'customCliAgent.launch': {
    terminal: CustomCliLaunchPublicTerminal
    frameSeq?: number
    customAgentId: string
    customAgentName: string
    promptDelivered?: boolean
    warning?: string
  }
  'terminal.agentId': { orcaSessionId: OrcaSessionAddress | null }
  'terminal.agentStatus': { agentStatus: RuntimeTerminalAgentStatus }
  'terminal.chatAgentState': { chatAgent: ChatAgentWatchdogState | null; history?: string | null }
  'terminal.close': { close: RuntimeTerminalClose }
  'terminal.closeAll': RuntimeWorktreeTerminalCloseResult
  'terminal.closeTab': { close: RuntimeTerminalClose }
  'terminal.create': WindowTabCreateReply & { frameSeq?: number }
  'terminal.createAgentSession': RuntimeCreateAgentSessionResult
  'terminal.ensureAgentSession': RuntimeEnsureAgentSessionResult
  'terminal.focus': { focus: RuntimeTerminalFocus }
  'terminal.inferCodexQuestionSkip': { applied: boolean }
  'terminal.inspectProcess': { process: TerminalProcessInspection }
  'terminal.isRunningAgent': { isRunningAgent: boolean }
  'terminal.list': RuntimeTerminalListResult | RuntimeTerminalListResultWithoutPreview
  'terminal.read': { terminal: RuntimeTerminalRead }
  'terminal.readKittyFile': TerminalKittyFileResult
  'terminal.recoverPane': { terminal: RuntimeTerminalResolvePane }
  'terminal.rename': { rename: RuntimeTerminalRename }
  'terminal.resolveActive': { handle: string }
  'terminal.resolveIdentity': { identity: { handle: string; live: boolean } }
  'terminal.resolvePane': {
    terminal: RuntimeTerminalResolvePane
    /** Only when asked with a `conversationId`; older hosts never send it. */
    conversationCameFromPane?: boolean
  }
  'terminal.restartAgent': { restart: PaneAgentRestartResult }
  'terminal.restoreFit': { restored: boolean }
  'terminal.reveal': { reveal: RuntimeTerminalReveal }
  'terminal.send': { send: RuntimeTerminalSend }
  'terminal.setPaneTitle': { paneTitle: RuntimeTerminalSetPaneTitle }
  'terminal.show': { terminal: RuntimeTerminalShow }
  'terminal.split': { split: RuntimeTerminalSplit }
  'terminal.stopExact': ExactTerminalStopResult
  'terminal.submitInput': { input: string }
  'terminal.viewClaudeAgent': { view: ClaudeAgentViewResult }
  'terminal.wait': { wait: RuntimeTerminalWait }
  'terminal.waitForSetup': { settled: true }
}
