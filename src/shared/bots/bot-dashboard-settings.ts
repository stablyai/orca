import type { AgentDashboardMode } from '../ui-chrome/ui-chrome-types'

export type BotDashboardSettings = {
  /** How the Bots board opens, as `experimentalAgentDashboardMode` does for agents. Defaults to in-window. */
  botDashboardMode?: AgentDashboardMode
}
