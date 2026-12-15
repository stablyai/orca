import type { AgentDashboardMode } from '../ui-chrome/ui-chrome-types'

// Split out of GlobalSettings (global-settings-types.ts) to keep that file under the line ratchet.
export type GlobalSettingsExperimentalFlags = {
  /** Opt-in animated pet overlay; off unmounts it and renderer toggles apply immediately. */
  experimentalPet: boolean
  /** Legacy persisted key from before the sidekick -> pet rename; read only during migration, new writes use experimentalPet. */
  experimentalSidekick?: boolean
  /** Experimental: left-sidebar Agents view — threaded feed of agent completions, blocking/unread state, worktree creation. */
  experimentalActivity: boolean
  /** Experimental: pop-out Kanban dashboard for monitoring and opening agent terminals across worktrees. */
  experimentalAgentDashboardPopout?: boolean
  /** Set the first time the Agent Dashboard is enabled, so its opt-in row stays findable after it is turned off. */
  experimentalAgentDashboardEverEnabled?: boolean
  /** Experimental: panel beside chats and terminals listing the agents each agent works with; off mounts nothing. */
  experimentalOrchestrationPanel?: boolean
  /** Experimental: icon-only app rail left of the workspace list for switching between Topo destinations; on for new profiles, off for profiles saved before this default. */
  experimentalAppRail?: boolean
  /** App rail slides off-screen and peeks back on left-edge hover or keyboard focus, like the macOS Dock's auto-hide. */
  appRailAutoHide?: boolean
  /** Experimental: Activity Center inbox on the app rail for agents and bots needing attention; requires experimentalAppRail. */
  experimentalActivityCenter?: boolean
  /** Set after the one-time legacy Agents tab introduction has been acknowledged. */
  agentsSidebarIntroShown?: boolean
  /** True when the profile previously opted into the legacy Agents view. */
  agentsSidebarMigratedFromExperimental?: boolean
  /** How the Agent Dashboard opens: an in-window companion board or a separate pop-out window. Defaults to in-window. */
  experimentalAgentDashboardMode?: AgentDashboardMode
  /** Includes stale quiet agents as a fourth Agent Dashboard column. */
  experimentalAgentDashboardShowIdle?: boolean
  /** One-shot migration guard for defaulting the Agents view off; later explicit opt-ins persist normally. */
  experimentalActivityDefaultedOffForAllUsers?: boolean
  /** Experimental: automatically sleep completed, resumable background agent terminals. */
  experimentalAgentHibernation?: boolean
  /** Milliseconds a completed agent must stay idle before hibernation can be considered. */
  agentHibernationIdleMs?: number
  /** Experimental: opt-in preview of the updated worktree-card layout and metadata behavior. */
  experimentalNewWorktreeCardStyle?: boolean
  /** Plugin frames as isolated guests (default on); main-only kill switch, see plugin-frame-isolation.ts. */
  experimentalPluginIsolatedFrames?: boolean
  /** Experimental: per-workspace on-demand environment recipes and setup surface. */
  experimentalEphemeralVms?: boolean
  /** Windows: add WSL distros as hosts, each running its own Topo server. On by default; see wsl-hosts-setting.ts. */
  experimentalWslHosts?: boolean
  /** One-shot guard: the pre-rollout false default flips on once; later explicit false sticks. */
  experimentalWslHostsDefaultedOn?: boolean
  /** Declined the add-project offer to run a `\\wsl.localhost` project's distro as a host. */
  wslHostOfferDismissed?: boolean
}
