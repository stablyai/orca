import type { EventProps } from './telemetry-event-classification'
import type { SidebarChoiceContext } from './schemas/telemetry-worktree-card-event-schemas'
import type { BrowserExtensionsBannerAssignment } from '../browser/extensions/browser-extensions-banner'
import type { AgentDashboardSurface } from './schemas/telemetry-agent-dashboard-event-schemas'
import type { MilestoneInstallCohort } from './schemas/telemetry-protected-milestone-schemas'
import type { AgentKind } from './schemas/telemetry-property-schemas'
import type { FeatureInteractionId } from '../feature-education/interactions/feature-interaction-catalog'

export const TELEMETRY_INSTALL_ID_MAX_LENGTH = 64

export function isTelemetryInstallId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= TELEMETRY_INSTALL_ID_MAX_LENGTH
  )
}

export type OnboardingAgentSurfaceCohort = 'control' | 'treatment'

export function parseOnboardingAgentSurfaceCohort(
  value: unknown
): OnboardingAgentSurfaceCohort | undefined {
  return value === 'control' || value === 'treatment' ? value : undefined
}

type ChatUiLaunchTipTargeting =
  | { mode: 'all' }
  | { mode: 'eligible-harnesses'; eligible: boolean }
  | { mode: 'not-switched'; eligible: boolean }

export type ChatUiLaunchTipCohort =
  | 'control'
  | 'treatment'
  | 'treatment-live-switch'
  | 'treatment-swapped-buttons'
  | 'treatment-center'

export type TelemetrySettings = {
  /** New users: true at install. Existing users: null until they resolve the first-launch banner.
   *  Absent on a profile only a server has opened; anything but true means not sharing. */
  optedIn?: boolean | null
  /** Local day sharing last turned on after being off; daily rows up to it are never sent. */
  sharingResumedDay?: string
  /** A launch or toggle saw sharing off and its resumed day is not yet stamped. */
  sharingWasOff?: boolean
  /** Anonymous UUID v4. Generated on first run. Stable across launches; not surfaced in the UI. */
  installId: string
  /** Cohort marker: true for pre-existing profiles (gates the opt-in banner), false for fresh installs. */
  existedBeforeTelemetryRelease: boolean
  /** Frozen 50/50 assignment for fresh installs; absent for profiles predating the experiment. */
  onboardingLanguageCohort?: 'control' | 'treatment'
  /** Frozen on the first interactive desktop launch of a fresh install. */
  onboardingAgentSurfaceCohort?: OnboardingAgentSurfaceCohort
  /** Historical 70% control / 30% assignment; never changed by delivery expansions. */
  chatUiLaunchTipCohort?: ChatUiLaunchTipCohort
  /** Frozen corner-card-v3 assignment: 3/7 treatment for old controls, 60% for new enrollees. */
  chatUiLaunchTipRolloutCohort?: 'control' | 'treatment'
  /** Treatment cards split equally by eligibility; frozen locally from settings, never usage history. */
  chatUiLaunchTipButtonEmphasis?: 'normal' | 'swapped'
  chatUiLaunchTipTargeting?: ChatUiLaunchTipTargeting
  /** Written by main only; picks the browser extensions banner this install follows. */
  browserExtensionsBanner?: BrowserExtensionsBannerAssignment
  /** Local UTC-day cursors cap dashboard observations across restarts; at most two writes a day. */
  agentDashboardActiveDays?: Partial<Record<AgentDashboardSurface, number>>
  /** UTC day of the last unsampled chat send per client and agent switch outcome; at most three writes a day. */
  chatMessageSentDays?: Partial<Record<'desktop' | 'mobile' | 'switch', number>>
  /** UTC day (`YYYY-MM-DD`) `agent_started` was last queued per `agent_kind`. */
  agentStartedDays?: Record<string, string>
  /** UTC day index and accepted count per event key with a `single` delivery rule. */
  eventDeliverySingleCounts?: Record<string, { day: number; count: number }>
  /** UTC day of the last reported long-running agent hook; caps reports at once every two days. */
  agentHookRanLongDay?: number
  /** UTC day `claude_added_model_refused` was last reported; at most one a day. */
  addedModelRefusedDay?: number
  agyAccounts?: {
    day: number
    counts: EventProps<'agy_account_result'>['counts']
  }
  /** UTC day `managed_agent_update` last reported each agent, trigger and result. */
  managedAgentUpdateDays?: Record<string, number>
  /** Picker accepts counted for one UTC day, sent as daily rows once that day ends. */
  pickerAccepts?: {
    day: number
    counts: [agentKind: AgentKind, itemKind: 'command' | 'skill', count: number][]
  }
  /** UTC-day cursors written only after the SDK accepted the milestone capture; at most two writes a day. */
  protectedMilestones?: {
    installCohort?: MilestoneInstallCohort
    firstAgentInteractionDay?: number
    meaningfulActivityDay?: number
  }
  /** Per-profile cursors for hook telemetry (at most two writes per profile; dashboard takes first per install). */
  agentHookMilestones?: {
    firstTerminalStartSeen?: true
    firstHookHeard?: true
  }
  /** Last claimed UTC day index for daily orchestration outcomes; persisted before capture. */
  orchestrationOutcomesDay?: number
  /** Only keep the initial preferences until the matching follow-up. */
  sidebarChoices?: Partial<
    Record<
      SidebarChoiceContext['picker'],
      { dueAt: number; context: SidebarChoiceContext } | 'done'
    >
  >
  /** Last claimed UTC day index for daily automation runs outcomes; persisted before capture. */
  automationRunsOutcomesDay?: number
  /** Last claimed UTC day index for daily usage summary; persisted before capture. */
  usageDailyDay?: number
  /** Bounded checkpoint of today/yesterday usage counters for the active install identity. */
  usageDailyPending?: {
    installId: string
    days: {
      day: number
      agentStartsByKind?: Partial<Record<AgentKind, number>>
      nativeChatMessages?: number
      workspacesCreated?: number
      mobileSessionsOpened?: number
      featureInteractions?: Partial<Record<FeatureInteractionId, number>>
    }[]
  }
  /** Desktop launch id whose app_opened send already succeeded, so backend restarts do not repeat it. */
  appOpenedLastLaunchId?: string
}
