import { chatMoveResultSchema } from '../native-chat/chat-move-reason'
import { agentHookEventSchemas as agentHookLifecycleEventSchemas } from './schemas/telemetry-agent-hook-event-schemas'
import { automaticAccountSwitchEventSchemas } from './schemas/telemetry-automatic-account-switch-event-schemas'
import { agentShareFailedSchema } from './schemas/telemetry-agent-share-event-schemas'
import { settingsFileStatusSchema } from './schemas/telemetry-settings-file-event-schemas'
import { codexHistoryMoveStatusSchema } from './schemas/telemetry-codex-history-move-event-schemas'
import { codexHistoryCopiesCleanupSchema } from './schemas/telemetry-codex-history-copies-event-schemas'
import * as onboardingLanguage from './schemas/telemetry-onboarding-language-schemas'
import { agentTokenUsageDailySchema } from './schemas/telemetry-agent-token-usage-schema'
import { codexLegacyHistoryImportSchema } from './schemas/telemetry-codex-legacy-history-event-schemas'
import { legacyJournalRetirementTelemetrySchema } from './schemas/telemetry-legacy-journal-retirement-schema'
import { botOutcomeEventSchemas } from './schemas/telemetry-bot-outcome-schemas'
import { gitPackRepackSchema } from './schemas/telemetry-git-repack-event-schema'
import * as deletedChats from './schemas/telemetry-deleted-chats-event-schemas'
import {
  agentDashboardActiveSchema,
  agentDashboardEnabledSchema,
  agentDashboardOpenedSchema
} from './schemas/telemetry-agent-dashboard-event-schemas'
import {
  agentErrorSchema,
  terminalAccountRefusedSchema,
  agentPromptSentSchema,
  agentStartedSchema,
  terminalAgentWakeOutcomeSchema,
  activityBarPositionChangedSchema,
  appEventSchemas,
  appStarredOrcaSchema,
  featureInteractionUsageBucketReachedSchema,
  repoAddedSchema,
  starNagOutcomeEventSchema,
  usageMachineSwitchOutcomeSchema,
  workspaceCreatedSchema
} from './schemas/telemetry-app-event-schemas'
import {
  agentHookEventSchemas,
  codexTrustGrantSchema,
  daemonAdoptedSchema,
  daemonAsyncIoHealthSchema,
  daemonAuditEligibilitySchema,
  daemonFolderAccessNoticeSchema,
  daemonLifecycleSchema,
  daemonPtyCwdDenialCaptureSchema,
  daemonPtyCwdVerdictSchema,
  daemonStartFailedSchema,
  macDaemonStartSchema,
  mainThreadHangDetectedSchema,
  profileStateAuthoritySelectedSchema,
  remoteOutboundBudgetCloseSchema,
  runtimeRpcStartFailedSchema,
  settingsChangedSchema
} from './schemas/telemetry-daemon-event-schemas'
import {
  codexServerLaunchedSchema,
  codexServerStartedSchema,
  codexSharedServerProblemSchema,
  rustNativeDaemonLaunchSchema,
  slowProcessStartSchema,
  appImageCopyMissingSchema
} from './schemas/telemetry-daemon-runtime-event-schemas'
import {
  bunAotRuntimeHealthSchema,
  bunAotRuntimeLifecycleSchema
} from './schemas/telemetry-bun-aot-event-schemas'
import {
  contextualTourOutcomeSchema,
  contextualTourShownSchema,
  setupGuideClosedSchema,
  setupGuideOpenedSchema,
  setupGuideStepCompletedSchema,
  terminalPaneSplitSchema,
  toastActionOverModalSchema
} from './schemas/telemetry-feature-education-event-schemas'
import { workflowOutcomeEventSchemas } from './schemas/telemetry-workflow-outcome-schemas'
import {
  botItemRestoreOutcomeSchema,
  chatUiFeatureTipActionSchema,
  chatUiFeatureTipExposureSchema,
  agentDefaultSurfaceChangedSchema,
  chatUiFeatureTipShownSchema,
  cmdJPaletteFeatureTipAcknowledgedSchema,
  cmdJPaletteFeatureTipShownSchema,
  featureWallClosedSchema,
  featureWallDocsClickedSchema,
  featureWallFeatureSelectedSchema,
  featureWallGroupSelectedSchema,
  featureWallOpenedSchema,
  featureWallTileClickedSchema,
  featureWallTileFocusedSchema,
  mobileSessionOpenedSchema,
  nativeChatEventSchemas,
  orcaCliFeatureTipSetupClickedSchema,
  orcaCliFeatureTipSetupResultSchema,
  orcaCliFeatureTipShownSchema,
  telemetryOptedInSchema,
  telemetryOptedOutSchema
} from './schemas/telemetry-native-feature-event-schemas'
import { promoCardActionSchema } from './schemas/telemetry-promo-card-event-schemas'
import {
  activationChecklistItemCompletedSchema,
  onboardingAgentPickedSchema,
  onboardingCompletedSchema,
  onboardingDismissedSchema,
  onboardingFeatureSetupRunSchema,
  onboardingFeatureSetupTerminalInteractedSchema,
  onboardingFeatureSetupTerminalOpenedSchema,
  onboardingFeatureSetupToggledSchema,
  onboardingGhosttyDiscoveredSchema,
  onboardingGhosttyImportClickedSchema,
  onboardingGhosttyImportFailedSchema,
  onboardingStartedSchema,
  onboardingStep4PathClickedSchema,
  onboardingStep4PathFailedSchema,
  onboardingStepCompletedSchema,
  onboardingStepSkippedSchema,
  onboardingStepViewedSchema,
  onboardingTaskSourcesSnapshotSchema,
  onboardingTourOutcomeEventSchema,
  onboardingWindowsTerminalSnapshotSchema
} from './schemas/telemetry-onboarding-event-schemas'
import {
  addRepoDefaultCheckoutHandoffSchema,
  addRepoExistingWorkspacesDetectedSchema,
  addRepoNestedImportActionSchema,
  addRepoNestedImportResultSchema,
  addRepoNestedScanResultSchema,
  addRepoSetupStepActionEventSchema,
  multiRepoProjectChangedSchema,
  setupScriptPromptActionSchema,
  setupScriptPromptShownSchema,
  workspaceCreateFailedSchema
} from './schemas/telemetry-repository-event-schemas'
import { pluginInstalledSchema } from './schemas/telemetry-plugin-event-schemas'
import { browserExtensionsEventSchemas } from '../browser/extensions/browser-extensions-banner'
import {
  firstAgentInteractionSchema,
  meaningfulActivityDaySchema
} from './schemas/telemetry-protected-milestone-schemas'
import { sshRemoteRuntimeResolvedSchema } from './schemas/telemetry-ssh-runtime-event-schemas'
import { terminalInputAfterRestartSchema } from './schemas/telemetry-terminal-input-event-schemas'
import { wslHookInstallSchema } from './schemas/telemetry-wsl-hook-install-schema'
import {
  wslAccountDeliverySchema,
  wslUsageSnapshotSchema
} from './schemas/telemetry-wsl-usage-event-schemas'
import {
  sidebarChoiceSnapshotSchema,
  worktreeCardsIntroActionSchema,
  worktreeCardStyleChangedSchema
} from './schemas/telemetry-worktree-card-event-schemas'
import { paneHeaderEventSchemas } from './schemas/telemetry-pane-header-event-schemas'
import * as appRailSchemas from './schemas/telemetry-app-rail-event-schemas'
import * as sshHostServer from './schemas/telemetry-ssh-host-server-event-schemas'
import { remoteOutcomesEventSchemas } from './schemas/telemetry-remote-outcomes-event-schemas'
import {
  wslMoveHostHealthSchema,
  wslMoveOrchestratorSchema,
  wslMoveSchema
} from './schemas/telemetry-wsl-move-event-schemas'
import { agentHookEventSchemas as agentHookControlsEventSchemas } from './schemas/telemetry-agent-hook-controls-event-schemas'
import { orchestrationOutcomeEventSchemas } from './schemas/telemetry-orchestration-outcome-event-schemas'
import { pullRequestSidebarEventSchemas } from './schemas/telemetry-pull-request-sidebar-event-schemas'
import { usageDailySchema } from './schemas/telemetry-usage-daily-event-schema'

// Breaking payload changes require a new event name to keep historical rows distinguishable; optional additions are safe.
export const eventSchemas = {
  agent_dashboard_active: agentDashboardActiveSchema,
  agent_dashboard_enabled: agentDashboardEnabledSchema,
  agent_dashboard_opened: agentDashboardOpenedSchema,
  ...appEventSchemas,
  activity_bar_position_changed: activityBarPositionChangedSchema,
  usage_machine_switch_outcome: usageMachineSwitchOutcomeSchema,
  app_starred_orca: appStarredOrcaSchema,
  star_nag_outcome: starNagOutcomeEventSchema,
  feature_interaction_usage_bucket_reached: featureInteractionUsageBucketReachedSchema,
  first_agent_interaction: firstAgentInteractionSchema,
  meaningful_activity_day: meaningfulActivityDaySchema,

  repo_added: repoAddedSchema,
  add_repo_setup_step_action: addRepoSetupStepActionEventSchema,
  add_repo_existing_workspaces_detected: addRepoExistingWorkspacesDetectedSchema,
  add_repo_default_checkout_handoff: addRepoDefaultCheckoutHandoffSchema,
  add_repo_nested_scan_result: addRepoNestedScanResultSchema,
  add_repo_nested_import_action: addRepoNestedImportActionSchema,
  add_repo_nested_import_result: addRepoNestedImportResultSchema,
  multi_repo_project_changed: multiRepoProjectChangedSchema,
  workspace_created: workspaceCreatedSchema,
  workspace_create_failed: workspaceCreateFailedSchema,
  setup_script_prompt_shown: setupScriptPromptShownSchema,
  setup_script_prompt_action: setupScriptPromptActionSchema,

  agent_token_usage_daily: agentTokenUsageDailySchema,
  agent_started: agentStartedSchema,
  agent_prompt_sent: agentPromptSentSchema,
  agent_error: agentErrorSchema,
  terminal_account_refused: terminalAccountRefusedSchema,
  terminal_agent_wake_outcome: terminalAgentWakeOutcomeSchema,
  ...agentHookEventSchemas,
  ...agentHookControlsEventSchemas,

  daemon_start_failed: daemonStartFailedSchema,
  rust_native_daemon_launch: rustNativeDaemonLaunchSchema,
  slow_process_start: slowProcessStartSchema,
  appimage_copy_missing: appImageCopyMissingSchema,
  bun_aot_runtime_lifecycle: bunAotRuntimeLifecycleSchema,
  bun_aot_runtime_health: bunAotRuntimeHealthSchema,
  main_thread_hang_detected: mainThreadHangDetectedSchema,
  daemon_lifecycle: daemonLifecycleSchema,
  daemon_adopted: daemonAdoptedSchema,
  mac_daemon_start: macDaemonStartSchema,
  daemon_async_io_health: daemonAsyncIoHealthSchema,
  daemon_pty_cwd_denied: daemonPtyCwdVerdictSchema,
  daemon_pty_cwd_readable: daemonPtyCwdVerdictSchema,
  daemon_pty_cwd_denial_capture: daemonPtyCwdDenialCaptureSchema,
  daemon_folder_access_notice: daemonFolderAccessNoticeSchema,
  daemon_audit_eligibility: daemonAuditEligibilitySchema,
  runtime_rpc_start_failed: runtimeRpcStartFailedSchema,
  remote_outbound_budget_close: remoteOutboundBudgetCloseSchema,
  profile_state_authority_selected: profileStateAuthoritySelectedSchema,

  codex_trust_grant: codexTrustGrantSchema,
  codex_server_launched: codexServerLaunchedSchema,
  codex_server_started: codexServerStartedSchema,
  codex_shared_server_problem: codexSharedServerProblemSchema,

  settings_changed: settingsChangedSchema,
  sidebar_choice_snapshot: sidebarChoiceSnapshotSchema,
  worktree_card_style_changed: worktreeCardStyleChangedSchema,
  worktree_cards_intro_action: worktreeCardsIntroActionSchema,
  app_rail_auto_hide_toggled: appRailSchemas.appRailAutoHideToggledSchema,
  app_rail_intro_action: appRailSchemas.appRailIntroActionSchema,
  promo_card_action: promoCardActionSchema,

  ...nativeChatEventSchemas,
  ...paneHeaderEventSchemas,
  bot_item_restore_outcome: botItemRestoreOutcomeSchema,
  mobile_session_opened: mobileSessionOpenedSchema,

  telemetry_opted_in: telemetryOptedInSchema,
  telemetry_opted_out: telemetryOptedOutSchema,

  orca_cli_feature_tip_shown: orcaCliFeatureTipShownSchema,
  orca_cli_feature_tip_setup_clicked: orcaCliFeatureTipSetupClickedSchema,
  orca_cli_feature_tip_setup_result: orcaCliFeatureTipSetupResultSchema,
  cmd_j_palette_feature_tip_shown: cmdJPaletteFeatureTipShownSchema,
  cmd_j_palette_feature_tip_acknowledged: cmdJPaletteFeatureTipAcknowledgedSchema,
  chat_ui_feature_tip_shown: chatUiFeatureTipShownSchema,
  chat_ui_feature_tip_action: chatUiFeatureTipActionSchema,
  chat_ui_feature_tip_exposure: chatUiFeatureTipExposureSchema,
  agent_default_surface_changed: agentDefaultSurfaceChangedSchema,

  feature_wall_opened: featureWallOpenedSchema,
  feature_wall_closed: featureWallClosedSchema,
  feature_wall_tile_focused: featureWallTileFocusedSchema,
  feature_wall_tile_clicked: featureWallTileClickedSchema,
  feature_wall_group_selected: featureWallGroupSelectedSchema,
  feature_wall_feature_selected: featureWallFeatureSelectedSchema,
  feature_wall_docs_clicked: featureWallDocsClickedSchema,

  onboarding_language_picker_opened: onboardingLanguage.onboardingLanguagePickerOpenedSchema,
  onboarding_language_changed: onboardingLanguage.onboardingLanguageChangedSchema,
  onboarding_language_requested: onboardingLanguage.onboardingLanguageRequestedSchema,
  onboarding_started: onboardingStartedSchema,
  onboarding_step_viewed: onboardingStepViewedSchema,
  onboarding_step_completed: onboardingStepCompletedSchema,
  onboarding_step_skipped: onboardingStepSkippedSchema,
  onboarding_tour_outcome: onboardingTourOutcomeEventSchema,
  onboarding_step4_path_clicked: onboardingStep4PathClickedSchema,
  onboarding_step4_path_failed: onboardingStep4PathFailedSchema,
  onboarding_task_sources_snapshot: onboardingTaskSourcesSnapshotSchema,
  onboarding_windows_terminal_snapshot: onboardingWindowsTerminalSnapshotSchema,
  onboarding_completed: onboardingCompletedSchema,
  onboarding_dismissed: onboardingDismissedSchema,
  onboarding_agent_picked: onboardingAgentPickedSchema,
  onboarding_ghostty_discovered: onboardingGhosttyDiscoveredSchema,
  onboarding_ghostty_import_clicked: onboardingGhosttyImportClickedSchema,
  onboarding_ghostty_import_failed: onboardingGhosttyImportFailedSchema,
  onboarding_feature_setup_toggled: onboardingFeatureSetupToggledSchema,
  onboarding_feature_setup_run: onboardingFeatureSetupRunSchema,
  onboarding_feature_setup_terminal_opened: onboardingFeatureSetupTerminalOpenedSchema,
  onboarding_feature_setup_terminal_interacted: onboardingFeatureSetupTerminalInteractedSchema,
  activation_checklist_item_completed: activationChecklistItemCompletedSchema,

  contextual_tour_shown: contextualTourShownSchema,
  contextual_tour_outcome: contextualTourOutcomeSchema,
  setup_guide_opened: setupGuideOpenedSchema,
  setup_guide_closed: setupGuideClosedSchema,
  setup_guide_step_completed: setupGuideStepCompletedSchema,
  terminal_pane_split: terminalPaneSplitSchema,
  toast_action_over_modal: toastActionOverModalSchema,

  ...workflowOutcomeEventSchemas,

  ssh_remote_runtime_resolved: sshRemoteRuntimeResolvedSchema,
  ssh_host_server_decided: sshHostServer.sshHostServerDecidedSchema,
  ssh_host_server_conversion: sshHostServer.sshHostServerConversionSchema,
  ssh_host_server_deploy_failed: sshHostServer.sshHostServerDeployFailedSchema,
  ssh_host_server_runtime: sshHostServer.sshHostServerRuntimeSchema,
  ...remoteOutcomesEventSchemas,
  agent_share_failed: agentShareFailedSchema,
  ssh_host_server_legacy_relay_bridge: sshHostServer.sshHostServerLegacyRelayBridgeSchema,

  wsl_move: wslMoveSchema,
  wsl_move_orchestrator: wslMoveOrchestratorSchema,
  wsl_move_host_health: wslMoveHostHealthSchema,

  terminal_input_after_restart: terminalInputAfterRestartSchema,
  wsl_hook_install: wslHookInstallSchema,
  wsl_account_delivery: wslAccountDeliverySchema,
  wsl_usage_snapshot: wslUsageSnapshotSchema,

  codex_legacy_history_import: codexLegacyHistoryImportSchema,
  legacy_journal_retirement: legacyJournalRetirementTelemetrySchema,
  chat_move_result: chatMoveResultSchema,
  chat_history_cleanup_run: deletedChats.chatHistoryCleanupRunSchema,
  deleted_chats_discard: deletedChats.deletedChatsDiscardSchema,

  git_pack_repack: gitPackRepackSchema,

  plugin_installed: pluginInstalledSchema,

  codex_history_move_status: codexHistoryMoveStatusSchema,
  settings_file_status: settingsFileStatusSchema,
  codex_history_copies_cleanup: codexHistoryCopiesCleanupSchema,

  ...automaticAccountSwitchEventSchemas,
  ...botOutcomeEventSchemas,
  ...browserExtensionsEventSchemas,
  ...agentHookLifecycleEventSchemas,
  ...orchestrationOutcomeEventSchemas,
  usage_daily: usageDailySchema,
  ...pullRequestSidebarEventSchemas
} as const
