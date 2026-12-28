import type { GlobalSettings } from './global-settings-types'

export const DEFAULT_EXPERIMENTAL_SETTINGS = {
  // Why: off keeps the cosmetic overlay unmounted for users who never opt in.
  experimentalPet: false,
  experimentalActivity: false,
  experimentalActivityDefaultedOffForAllUsers: true,
  experimentalAgentHibernation: false,
  experimentalSharedCodexServers: false,
  agentHibernationIdleMs: 30 * 60 * 1000,
  experimentalNewWorktreeCardStyle: true,
  experimentalWorktreeCardV2: true,
  // New profiles only; saved profiles without a choice keep both off (keepAppRailAndActivityCenterOffForExistingProfiles).
  experimentalAppRail: true,
  experimentalActivityCenter: true,
  experimentalEphemeralVms: false,
  experimentalBunAotRuntime: false,
  experimentalAnimationOffload: false,
  experimentalWslHosts: true,
  // Fresh profiles start past both one-shot WSL rollouts, so nothing in them reads as pre-rollout.
  experimentalWslHostsDefaultedOn: true,
  wslDriveLegacyGitRepoIds: [],
  experimentalOrchestrationPanel: false,
  experimentalSlackQuestionCards: false,
  experimentalFleetDashboard: false,
  experimentalWorkerFleet: false,
  fleetOfferComputerUse: false,
  experimentalShallowCloneRepack: false
} satisfies Partial<GlobalSettings>
