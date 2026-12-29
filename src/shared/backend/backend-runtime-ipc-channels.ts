import {
  BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL,
  WSL_MOVE_CALLS,
  WSL_HOST_HANDLER_CHANNELS,
  WSL_HOST_PUSH_CHANNELS
} from './backend-wsl-ipc-channels'
import { BACKEND_EMULATOR_INVOKES, BACKEND_EMULATOR_PUSHES } from './backend-emulator-ipc-channels'
import { SPEECH_IPC_CHANNELS, SPEECH_PUSH_CHANNELS } from './backend-document-ipc'
import { ORCA_UNINSTALL_IPC_CHANNELS } from '../uninstall/orca-uninstall-types'
import {
  BACKEND_EPHEMERAL_VM_INVOKES,
  BACKEND_EPHEMERAL_VM_PUSHES
} from './backend-ephemeral-vm-ipc-channels'
import { BACKEND_MOBILE_IPC_INVOKE_CHANNELS } from './backend-mobile-ipc-channels'
import {
  BACKEND_ORCA_PROFILES_IPC_INVOKE_CHANNELS,
  BACKEND_ORCA_PROFILES_HOST_SEND_CHANNELS
} from './backend-orca-profiles-ipc-channels'
import {
  BACKEND_LIMITS_IPC_INVOKE_CHANNELS,
  BACKEND_LIMITS_HOST_SEND_CHANNELS
} from './backend-limits-ipc-channels'
import {
  BACKEND_ACCOUNTS_IPC_INVOKE_CHANNELS,
  BACKEND_ACCOUNTS_HOST_SEND_CHANNELS
} from './backend-accounts-ipc-channels'
import {
  BACKEND_SSH_IPC_INVOKE_CHANNELS,
  BACKEND_SSH_HOST_SEND_CHANNELS
} from './backend-ssh-ipc-channels'
import {
  BACKEND_PLUGIN_IPC_INVOKE_CHANNELS,
  BACKEND_PLUGIN_HOST_SEND_CHANNELS
} from './backend-plugin-ipc-channels'
import { BACKEND_TELEMETRY_IPC_INVOKE_CHANNELS } from './backend-telemetry-ipc-channels'
import { OWNERSHIP_CREATED_ELSEWHERE_CHANNEL } from '../window-ownership/window-ownership-channels'
import {
  BACKEND_DESKTOP_STATE_HOST_SEND_CHANNELS,
  BACKEND_DESKTOP_STATE_IPC_INVOKE_CHANNELS
} from './backend-desktop-state-ipc-channels'
import {
  BACKEND_FILESYSTEM_HOST_SEND_CHANNELS,
  BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS
} from './backend-filesystem-ipc-channels'
import { BACKEND_INTEGRATION_IPC_INVOKE_CHANNELS } from './backend-integration-ipc-channels'
import {
  BACKEND_LOCAL_TOOLS_HOST_SEND_CHANNELS,
  BACKEND_LOCAL_TOOLS_IPC_INVOKE_CHANNELS
} from './backend-local-tools-ipc-channels'
import {
  BACKEND_NATIVE_CHAT_HOST_SEND_CHANNELS,
  BACKEND_NATIVE_CHAT_IPC_INVOKE_CHANNELS
} from './backend-native-chat-ipc-channels'
import {
  BACKEND_NOTEBOOK_HOST_SEND_CHANNELS,
  NOTEBOOK_IPC_CHANNELS
} from './backend-notebook-ipc-channels'
import {
  BACKEND_SKILLS_IPC_INVOKE_CHANNELS,
  BACKEND_SKILLS_HOST_SEND_CHANNELS
} from './backend-skills-ipc-channels'
import {
  BACKEND_TERMINAL_SERVICE_HOST_SEND_CHANNELS,
  BACKEND_TERMINAL_SERVICE_IPC_INVOKE_CHANNELS
} from './backend-terminal-ipc-channels'
import { BACKEND_WINDOW_GRAPH_IPC_INVOKE_CHANNELS } from './backend-window-graph-channel-names'
import { BACKEND_WINDOW_RELAY_HOST_SEND_CHANNELS } from './backend-window-relay-channel-names'
import {
  BACKEND_CATALOG_IPC_INVOKE_CHANNELS,
  CATALOG_BROADCASTS
} from './backend-worktree-ipc-channels'

import { STAR_NAG_IPC_CHANNELS } from '../feature-education/star-nag/star-nag-channels'

export const BACKEND_CORE_IPC_INVOKE_CHANNELS = [
  ...STAR_NAG_IPC_CHANNELS,
  ...ORCA_UNINSTALL_IPC_CHANNELS,
  ...BACKEND_CATALOG_IPC_INVOKE_CHANNELS,
  'automations:listExternalManagerForOwner',
  'automations:runExternalActionForOwner',
  'automations:retainExternalScopes',
  'automations:snapshotWorkspaceName',
  'hooks:check',
  'hooks:readIssueCommand',
  'hooks:writeIssueCommand',
  'hooks:inspectSetupScriptImports',
  'aiVault:listSessions',
  'aiVault:resolveSessionTitles',
  'aiVault:cancelListSessions',
  'aiVault:prepareSessionResume',
  'aiVault:prepareSessionHandoff',
  'aiVault:listSubagentSessions',
  'aiVault:getFirstUserPrompt',
  'aiVault:deleteSession',
  'aiVault:searchSessions',
  'aiVault:searchStatus',
  'aiVault:setSearchEnabled',
  'aiVault:clearSearchIndex',
  'aiVault:getScanProgress',
  'agentStatus:getSnapshot',
  'agentStatus:inferInterrupt',
  'agentStatus:inferQuestionAnswered',
  'agentStatus:hasVerifiableAgentProcess',
  'agentStatus:getMigrationUnsupportedSnapshot',
  'agentStatus:hasRestartOffers',
  ...BACKEND_INTEGRATION_IPC_INVOKE_CHANNELS,
  ...BACKEND_LOCAL_TOOLS_IPC_INVOKE_CHANNELS,
  'memory:getSnapshot',
  'memory:readPerfNoticeSignals',
  'app:holdsStructuredAgentSessions',
  'app:getFloatingTerminalCwd',
  'app:getFloatingMarkdownDirectory',
  'slackHandOff:redeem',
  'app:bunAotRuntime:getStatus',
  'app:bunAotRuntime:install',
  'app:bunAotRuntime:cancel',
  'app:bunAotRuntime:remove',
  'localhostWorktreeLabels:register',
  ...BACKEND_DESKTOP_STATE_IPC_INVOKE_CHANNELS,
  ...BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS,
  ...NOTEBOOK_IPC_CHANNELS,
  ...BACKEND_EMULATOR_INVOKES,
  ...SPEECH_IPC_CHANNELS,
  ...BACKEND_MOBILE_IPC_INVOKE_CHANNELS,
  ...BACKEND_NATIVE_CHAT_IPC_INVOKE_CHANNELS,
  ...WSL_HOST_HANDLER_CHANNELS,
  ...WSL_MOVE_CALLS,
  ...BACKEND_SSH_IPC_INVOKE_CHANNELS,
  ...BACKEND_ORCA_PROFILES_IPC_INVOKE_CHANNELS,
  ...BACKEND_LIMITS_IPC_INVOKE_CHANNELS,
  ...BACKEND_ACCOUNTS_IPC_INVOKE_CHANNELS,
  ...BACKEND_EPHEMERAL_VM_INVOKES,
  ...BACKEND_PLUGIN_IPC_INVOKE_CHANNELS,
  ...BACKEND_SKILLS_IPC_INVOKE_CHANNELS,
  ...BACKEND_TELEMETRY_IPC_INVOKE_CHANNELS,
  ...BACKEND_TERMINAL_SERVICE_IPC_INVOKE_CHANNELS,
  ...BACKEND_WINDOW_GRAPH_IPC_INVOKE_CHANNELS
] as const

export type BackendCoreIpcInvokeChannel = (typeof BACKEND_CORE_IPC_INVOKE_CHANNELS)[number]

/** Allow-listed renderer push channels the backend may ask main to deliver via `runtime-ipc.host`. */
export const BACKEND_CORE_IPC_HOST_SEND_CHANNELS = [
  ...BACKEND_EMULATOR_PUSHES,
  ...SPEECH_PUSH_CHANNELS,
  'orcaUninstall:progress',
  'app:structuredAgentSessionsHeldChanged',
  'app:agentSessionUploadRemoved',
  'bun-aot-runtime:progress',
  ...CATALOG_BROADCASTS,
  OWNERSHIP_CREATED_ELSEWHERE_CHANNEL,
  'repos:clone-progress',
  'projectGroups:scanNestedProgress',
  'workspaceCleanup:scanProgress',
  'workspaceSpace:progress',
  'aiVault:scanProgress',
  'aiVault:scanPartialSessions',
  'gh:prRefreshEvent',
  'gh:workItemMutated',
  'agentStatus:set',
  'agentStatus:clear',
  'agentStatus:migrationUnsupported',
  'agentStatus:migrationUnsupportedClear',
  'agentStatus:legacyWorkerTerminalRecovery',
  'agentStatus:restartOffersChanged',
  'agentStatus:awakeLease',
  'preflight:wslDistroRunning',
  ...BACKEND_DESKTOP_STATE_HOST_SEND_CHANNELS,
  ...BACKEND_LOCAL_TOOLS_HOST_SEND_CHANNELS,
  ...BACKEND_FILESYSTEM_HOST_SEND_CHANNELS,
  ...BACKEND_NOTEBOOK_HOST_SEND_CHANNELS,
  ...BACKEND_NATIVE_CHAT_HOST_SEND_CHANNELS,
  ...WSL_HOST_PUSH_CHANNELS,
  'wslMove:progress',
  'wslMoveOrchestrator:status',
  'wslMove:stayedWorkspaces',
  'runtimeEnvironments:wslAccountNotApplied',
  'wslHosts:awake',
  BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL,
  ...BACKEND_SSH_HOST_SEND_CHANNELS,
  ...BACKEND_EPHEMERAL_VM_PUSHES,
  ...BACKEND_PLUGIN_HOST_SEND_CHANNELS,
  ...BACKEND_SKILLS_HOST_SEND_CHANNELS,
  ...BACKEND_ORCA_PROFILES_HOST_SEND_CHANNELS,
  ...BACKEND_LIMITS_HOST_SEND_CHANNELS,
  ...BACKEND_ACCOUNTS_HOST_SEND_CHANNELS,
  ...BACKEND_TERMINAL_SERVICE_HOST_SEND_CHANNELS,
  ...BACKEND_WINDOW_RELAY_HOST_SEND_CHANNELS
] as const

export type BackendCoreIpcHostSendChannel = (typeof BACKEND_CORE_IPC_HOST_SEND_CHANNELS)[number]
