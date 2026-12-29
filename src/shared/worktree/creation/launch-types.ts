import type { StartupCommandDelivery } from '../../agent-launch/startup/codex-startup-delivery'
import type {
  AgentKind,
  LaunchSource,
  RequestKind
} from '../../telemetry/schemas/telemetry-property-schemas'
import type { SleepingAgentLaunchConfig } from '../../agent-session/lifecycle/agent-session-resume'
import type { SetupRunnerShell } from '../../agent-launch/startup/setup-runner-command'
import type { OrcaDefaultTabTemplate } from '../../workspace-setup/orca-yaml-hook-types'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import type { SessionOptionValue } from '../../native-chat/input/native-chat-session-options'

export type WorktreeSetupLaunch = {
  cwd?: string
  runnerScriptPath: string
  envVars: Record<string, string>
  shell?: SetupRunnerShell
  command?: string
  waitForAgentStartup?: boolean
  /** Set by the host that will watch this Setup finish (its auto-close is on); the command prints this token. */
  setupCompletionToken?: string
}

export type WorktreeStartupLaunch = {
  command: string
  env?: Record<string, string>
  launchConfig?: SleepingAgentLaunchConfig
  launchToken?: string
  launchAgent?: TuiAgent
  viewMode?: 'terminal' | 'chat'
  startupCommandDelivery?: StartupCommandDelivery
  /** Options `command` applies, shown on paired phones until the agent is typed into. */
  sessionOptions?: Record<string, SessionOptionValue>
  telemetry?: { agent_kind: AgentKind; launch_source: LaunchSource; request_kind: RequestKind }
}

export type WorktreeDefaultTabsLaunch = {
  tabs: OrcaDefaultTabTemplate[]
  runCommands: boolean
}
