import type { TuiAgent } from '../../../agent-launch/catalog/tui-agent'
import type { SleepingAgentLaunchConfig } from '../../../agent-session/lifecycle/agent-session-resume'

/** What a view shows for the agent main launched in a pane: the status its own start would seed. */
export type PaneLaunchFacts = {
  initialAgentStatus?: { agent: TuiAgent; prompt: string }
  launchConfig?: SleepingAgentLaunchConfig
  launchToken?: string
}
