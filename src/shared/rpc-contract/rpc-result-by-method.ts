import type { AccountRpcResults } from './accounts/account-rpc-results'
import type { AgentHookRpcResults } from './accounts/agent-hook-rpc-results'
import type { OrcaAccountRpcResults } from './accounts/orca-account-rpc-results'
import type { NotificationRpcResults } from './notifications/notifications-params'
import type { ThreadRpcResults } from './threads/threads-params'
import type { AgentActivityRpcResults } from './agent-activity/agent-activity-rpc-results'
import type { AgentRpcResults } from './agent-launch/agent-rpc-results'
import type { AgentTeamsRpcResults } from './agent-launch/agent-teams-rpc-results'
import type { AiVaultRpcResults } from './ai-vault/ai-vault-rpc-results'
import type { ArtifactRpcResults } from './artifacts/artifact-rpc-results'
import type { AutomationRpcResults } from './automations/automation-rpc-results'
import type { BotRpcResults } from './bots-rpc-results'
import type { BrowserRpcResults } from './browser/browser-rpc-results'
import type { ClientSettingsRpcResults } from './client-ui/client-settings-rpc-results'
import type { ClientUiRpcResults } from './client-ui/client-ui-rpc-results'
import type { ClipboardRpcResults } from './clipboard/clipboard-rpc-results'
import type { ComputerRpcResults } from './computer/computer-rpc-results'
import type { ConnectorRpcResults } from './connectors/connector-rpc-results'
import type { EmulatorRpcResults } from './emulator/emulator-rpc-results'
import type { FileRpcResults } from './filesystem/file-rpc-results'
import type { GitHubRpcResults } from './github/github-rpc-results'
import type { GoogleRpcResults } from './google-rpc-results'
import type { AgentCliUpdateRpcResults } from './host-management/agent-cli-update-rpc-results'
import type { EnvironmentRpcResults } from './host-management/environment-rpc-results'
import type { HostRpcResults } from './host-management/host-rpc-results'
import type { ManagedRuntimeRpcResults } from './host-management/managed-runtime-rpc-results'
import type { ManagedServerRpcResults } from './host-management/managed-server-rpc-results'
import type { PairingRpcResults } from './host-management/pairing-rpc-results'
import type { StatusRpcResults } from './host-management/status-rpc-results'
import type { JiraRpcResults } from './jira/jira-rpc-results'
import type { LinearRpcResults } from './linear/linear-rpc-results'
import type { LinkPreviewRpcResults } from './link-preview/link-preview-rpc-results'
import type { McpServerRpcResults } from './mcp-servers-rpc-results'
import type { OrchestrationRpcResults } from './orchestration/orchestration-rpc-results'
import type { OutboundWebhookRpcResults } from './outbound-webhooks/outbound-webhooks-rpc-results'
import type { PairedServerAskRpcResults } from './paired-server-asks-rpc-results'
import type { PluginRpcResults } from './plugins/plugin-rpc-results'
import type { PreflightRpcResults } from './preflight/preflight-rpc-results'
import type { ProjectRpcResults } from './projects/project-rpc-results'
import type { ReferenceRpcResults } from './references/reference-rpc-results'
import type { RepoRpcResults } from './repo-rpc-results'
import type { SessionTabRpcResults } from './session-tabs/session-tab-rpc-results'
import type { SkillRpcResults } from './skills/skill-rpc-results'
import type { BitbucketRpcResults } from './source-control/bitbucket-rpc-results'
import type { GitRpcResults } from './source-control/git-rpc-results'
import type { GitLabRpcResults } from './source-control/gitlab-rpc-results'
import type { HostedReviewRpcResults } from './source-control/hosted-review-rpc-results'
import type { SpeechRpcResults } from './speech/speech-rpc-results'
import type { SshRpcResults } from './ssh/ssh-rpc-results'
import type { AgentSessionRpcResults } from './structured-agent-session/agent-session-rpc-results'
import type { AutomaticWorkRpcResults } from './terminal/automatic-work-rpc-results'
import type { TerminalDaemonRpcResults } from './terminal/terminal-daemon-rpc-results'
import type { TerminalRpcResults } from './terminal/terminal-rpc-results'
import type { UpdaterRpcResults } from './updater/updater-rpc-results'
import type { WebhookRpcResults } from './webhooks-rpc-results'
import type { WindowOwnershipRpcResults } from './window-ownership/window-ownership-rpc-results'
import type { WorkspaceCleanupRpcResults } from './workspace-cleanup/workspace-cleanup-rpc-results'
import type { WorkspaceLayoutRpcResults } from './workspace-layout/workspace-layout-rpc-results'
import type { WorkspaceSpaceRpcResults } from './workspace-space/workspace-space-rpc-results'
import type { WorkspacePortRpcResults } from './workspaces/workspace-port-rpc-results'
import type { WorktreeRpcResults } from './workspaces/worktree-rpc-results'

/**
 * What this version's host answers, checked against its handlers in rpc-result-type-parity.ts.
 * Nothing parses a reply, so an older host may still answer an older shape.
 */
export type RpcResultByMethod = AccountRpcResults &
  AgentActivityRpcResults &
  AgentCliUpdateRpcResults &
  AgentHookRpcResults &
  AgentRpcResults &
  AgentSessionRpcResults &
  AgentTeamsRpcResults &
  AiVaultRpcResults &
  ArtifactRpcResults &
  AutomaticWorkRpcResults &
  AutomationRpcResults &
  BitbucketRpcResults &
  BotRpcResults &
  BrowserRpcResults &
  ClientSettingsRpcResults &
  ClientUiRpcResults &
  ClipboardRpcResults &
  ComputerRpcResults &
  ConnectorRpcResults &
  EmulatorRpcResults &
  EnvironmentRpcResults &
  FileRpcResults &
  GitHubRpcResults &
  GitLabRpcResults &
  GitRpcResults &
  GoogleRpcResults &
  HostRpcResults &
  HostedReviewRpcResults &
  JiraRpcResults &
  LinearRpcResults &
  LinkPreviewRpcResults &
  ManagedRuntimeRpcResults &
  ManagedServerRpcResults &
  McpServerRpcResults &
  NotificationRpcResults &
  ThreadRpcResults &
  OrcaAccountRpcResults &
  OrchestrationRpcResults &
  OutboundWebhookRpcResults &
  PairedServerAskRpcResults &
  PairingRpcResults &
  PluginRpcResults &
  PreflightRpcResults &
  ProjectRpcResults &
  ReferenceRpcResults &
  RepoRpcResults &
  SessionTabRpcResults &
  SkillRpcResults &
  SpeechRpcResults &
  SshRpcResults &
  StatusRpcResults &
  TerminalDaemonRpcResults &
  TerminalRpcResults &
  UpdaterRpcResults &
  WebhookRpcResults &
  WindowOwnershipRpcResults &
  WorkspaceCleanupRpcResults &
  WorkspaceLayoutRpcResults &
  WorkspacePortRpcResults &
  WorkspaceSpaceRpcResults &
  WorktreeRpcResults
