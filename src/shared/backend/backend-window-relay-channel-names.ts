import { AGENT_HOOK_NOTICE_CHANNEL } from '../agent-hook-listener/configuration/agent-hook-notice'

export const BACKEND_WINDOW_RELAY_BROADCAST_CHANNELS = [
  'star-nag:hide',
  'automations:changed',
  'bots:changed',
  'mobile:devicesChanged',
  'browser:session:profilesChanged',
  'runtime:orchestrationSessionWorkersChanged',
  'runtime:peerMailReturned',
  'runtime:mcpServersChanged',
  'runtime:threadsChanged',
  'ui:sleepingMailChanged',
  'claudeAccounts:selectedElsewhere',
  'antigravityAccounts:selectedElsewhere',
  'linear:linkedIssueUpdated',
  'runtime:sidebarInputsChanged'
] as const

export const BACKEND_WINDOW_RELAY_WINDOW_SEND_CHANNELS = [
  'star-nag:show',
  'star-nag:recorderChanged',
  'worktree:baseStatus',
  'worktree:remoteBranchConflict',
  'ui:activateWorktree',
  'ui:createTerminal',
  'ui:splitTerminal',
  'ui:terminalSplitEqualized',
  'ui:focusTerminal',
  'ui:focusEditorTab',
  'ui:moveSessionTab',
  'ui:openFileFromMobile',
  'ui:revealEditorTabFromRuntime',
  'ui:openDiffFromMobile',
  'ui:workspaceSleep',
  'ui:projectMovePause',
  'ui:wslMoveTypingLock',
  'wslMoveOrchestrator:requestSleptPanes',
  'ui:resumeSleepingAgents',
  'ui:renameTerminal',
  'ui:setPaneTitle',
  'ui:setTabViewMode',
  'ui:closeTerminal',
  'runtime:terminalFitOverrideChanged',
  'runtime:terminalDriverChanged',
  'runtime:browserDriverChanged',
  'runtime:browserRemoteViewersChanged',
  'runtime:clientHostedBrowserRowsChanged',
  'runtime:nativeChatLaunchDraftResolved',
  'ui:agentLaunchPaneVerdict',
  'ui:startupDraftNotPasted',
  'ui:launchRecipe',
  'ui:agentHeldForUnsentText',
  AGENT_HOOK_NOTICE_CHANNEL,
  'ui:emulatorAutoAttach',
  'emulator:pane-focus',
  'emulator:session-ended',
  'terminal:requestTabMount',
  'terminal:requestTabCreate',
  'ui:publishAgentLaunchTab',
  'ui:revealTerminalPane',
  'ui:applyAgentPaneActivity',
  'ui:terminalTabCloseRequest',
  'ui:sessionTabCloseRequest',
  'ui:terminalPaneMoveToNewTabRequest'
] as const

export const BACKEND_WINDOW_RELAY_HOST_SEND_CHANNELS = [
  ...BACKEND_WINDOW_RELAY_BROADCAST_CHANNELS,
  ...BACKEND_WINDOW_RELAY_WINDOW_SEND_CHANNELS
] as const

export const BACKEND_WINDOW_RELAY_NOTIFY_CHANNELS = [
  'terminal:tabCreateReply',
  'agentLaunch:tabPublishReply',
  'ui:terminalPaneRevealReply',
  'ui:agentPaneActivityReply',
  'ui:resumeSleepingAgentsReply',
  'ui:projectMovePauseResponse',
  'ui:wslMoveTypingLockResponse',
  'ui:terminalTabCloseResponse',
  'ui:sessionTabCloseResponse',
  'ui:terminalPaneMoveToNewTabReply',
  'ui:sleepingMailSnapshot',
  'ui:sleepingMailAvailability'
] as const
