import { AGENT_HOOK_NOTICE_CHANNEL } from '../agent-hook-listener/configuration/agent-hook-notice'
import { OWNERSHIP_CREATED_ELSEWHERE_CHANNEL } from '../window-ownership/window-ownership-contracts'
import { CATALOG_BROADCASTS } from './backend-worktree-ipc-channels'

export const BACKEND_WINDOW_RELAY_BROADCAST_CHANNELS = [
  'automations:changed',
  'bots:changed',
  'runtime:orchestrationSessionWorkersChanged',
  'runtime:peerMailReturned',
  'runtime:pipelineTrustRequested',
  'runtime:pipelineGateRequested',
  'runtime:mcpServersChanged',
  'ui:sleepingMailChanged',
  'claudeAccounts:selectedElsewhere',
  'antigravityAccounts:selectedElsewhere',
  'linear:linkedIssueUpdated',
  'runtime:sidebarInputsChanged'
] as const

export const BACKEND_WINDOW_RELAY_WINDOW_SEND_CHANNELS = [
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
  'ui:resumeSleepingAgents',
  'ui:renameTerminal',
  'ui:setPaneTitle',
  'ui:closeTerminal',
  'runtime:terminalFitOverrideChanged',
  'runtime:terminalDriverChanged',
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
  'ui:terminalTabCloseResponse',
  'ui:sessionTabCloseResponse',
  'ui:terminalPaneMoveToNewTabReply',
  'ui:sleepingMailSnapshot',
  'ui:sleepingMailAvailability'
] as const

const ALL_WINDOW_SENDS = [
  OWNERSHIP_CREATED_ELSEWHERE_CHANNEL,
  ...BACKEND_WINDOW_RELAY_WINDOW_SEND_CHANNELS
] as const
const EXTRA_BROADCASTS = [
  ...CATALOG_BROADCASTS,
  'agentStatus:restartOffersChanged',
  'agentStatus:legacyWorkerTerminalRecovery'
] as const
export type BackendWindowRelayBroadcastChannel =
  | (typeof BACKEND_WINDOW_RELAY_BROADCAST_CHANNELS)[number]
  | (typeof EXTRA_BROADCASTS)[number]
export type BackendWindowRelayWindowSendChannel = (typeof ALL_WINDOW_SENDS)[number]
/** Notifier channels compile only if listed; later-stage browser names compile for normal mode and are refused in backend mode. */
export type RuntimeNotifierBroadcastChannel =
  | BackendWindowRelayBroadcastChannel
  | 'browser:session:profilesChanged'
export type RuntimeNotifierWindowChannel =
  | BackendWindowRelayWindowSendChannel
  | 'runtime:clientHostedBrowserRowsChanged'
  | 'runtime:browserDriverChanged'
  | 'runtime:browserRemoteViewersChanged'

type Info =
  | {
      readonly kind: 'new-broadcast' | 'broadcast'
      readonly channel: BackendWindowRelayBroadcastChannel
    }
  | { readonly kind: 'window'; readonly channel: BackendWindowRelayWindowSendChannel }
  | {
      readonly kind: 'notify'
      readonly channel: (typeof BACKEND_WINDOW_RELAY_NOTIFY_CHANNELS)[number]
    }
const entries = <K extends Info['kind'], C extends string>(k: K, xs: readonly C[]) =>
  xs.map((channel) => [channel, { kind: k, channel }] as const)
const RELAY_CHANNELS = new Map<string, Info>([
  ...entries('new-broadcast', BACKEND_WINDOW_RELAY_BROADCAST_CHANNELS),
  ...entries('broadcast', EXTRA_BROADCASTS),
  ...entries('window', ALL_WINDOW_SENDS),
  ...entries('notify', BACKEND_WINDOW_RELAY_NOTIFY_CHANNELS)
])
export const lookupWindowRelayChannel = (ch: string): Info | null => RELAY_CHANNELS.get(ch) ?? null
