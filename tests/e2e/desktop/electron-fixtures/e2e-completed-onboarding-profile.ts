import {
  ONBOARDING_FINAL_STEP,
  ONBOARDING_FLOW_VERSION
} from '../../../../src/shared/onboarding/onboarding-defaults'
import { FEATURE_INTERACTION_IDS } from '../../../../src/shared/feature-education/interactions/feature-interaction-catalog'
import { FEATURE_TIP_IDS } from '../../../../src/shared/feature-education/feature-tips'
import { agentCliUpdateSettingsForMode } from '../../../../src/shared/updater/agent-cli-update-mode'
import { UI_LANGUAGE_ENGLISH } from '../../../../src/shared/i18n/ui-language'

const SEEN_FIRST_RUN_CONTEXTUAL_TOUR_IDS = [
  'workspace-board',
  'browser',
  'browser-extensions',
  'tasks',
  'automations',
  'workspace-creation'
] as const
const SEEN_FIRST_RUN_FEATURE_INTERACTION_TIMESTAMP = Date.parse('2026-01-01T00:00:00.000Z')

export function getE2ECompletedOnboardingProfile() {
  return {
    settings: {
      // Keep update checks from unpacking installed CLIs into each disposable test home.
      ...agentCliUpdateSettingsForMode('off'),
      // Specs assert English copy; the default follows the OS locale.
      uiLanguage: UI_LANGUAGE_ENGLISH,
      telemetry: {
        optedIn: true,
        installId: '00000000-0000-4000-8000-000000000000',
        existedBeforeTelemetryRelease: false
      }
    },
    onboarding: {
      flowVersion: ONBOARDING_FLOW_VERSION,
      closedAt: 1,
      outcome: 'completed',
      lastCompletedStep: ONBOARDING_FINAL_STEP
    },
    ui: {
      // Suppress first-run education overlays in completed-user fixtures.
      featureTipsSeenIds: [...FEATURE_TIP_IDS],
      featureInteractions: Object.fromEntries(
        FEATURE_INTERACTION_IDS.map((id) => [
          id,
          { firstInteractedAt: SEEN_FIRST_RUN_FEATURE_INTERACTION_TIMESTAMP }
        ])
      ),
      contextualToursSeenIds: [...SEEN_FIRST_RUN_CONTEXTUAL_TOUR_IDS],
      contextualToursAutoEligible: false,
      projectOrderManualDefaultNoticeDismissed: true,
      worktreeCardsIntroNoticeSeen: true,
      // Keep the browser import hint out of split-test pointer paths.
      browserImportHintHidden: true,
      // Suppress the usage-display toast in completed-user fixtures.
      usagePercentageDisplayChangeNoticeDismissed: true,
      statusBarCompactChangeNoticeDismissed: true,
      // Shown once when a Codex terminal appears; it can land mid-test and close an open menu.
      codexTerminalServerIsolationNoticeSeen: true
    }
  }
}
