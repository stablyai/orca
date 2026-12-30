/** Desktop profile-state IPC channels forwarded to the backend utility process. */

import type { PureClientDesktopOverlayPatch } from '../workspace-session/pure-client-desktop-overlay'

/** A retry or folded edit can leave a removal without the draft that identified its owner. */
export type BackendDesktopOverlayPatch = PureClientDesktopOverlayPatch & {
  readonly draftsRemovedHere?: readonly string[]
  /** A skipped edit may have matched a sibling's text before this tab moved. */
  readonly draftsFolded?: readonly string[]
}

export const BACKEND_SESSION_IPC_INVOKE_CHANNELS = [
  'session:get',
  'session:set',
  'session:patch',
  'session:patch-entries',
  'session:edit-browser-history',
  'session:flush',
  'session:list-host-ids',
  'session:list-pure-client-frozen',
  'session:list-unsaved-server-files',
  'session:set-pure-client-frozen',
  'session:save-pure-client-desktop-overlay',
  'session:forget-recovered-texts',
  'session:confirm-rehydration',
  'session:release-rehydration-barrier',
  'session:read-terminal-scrollback',
  'session:close-terminal-surface'
] as const

export const BACKEND_SETTINGS_IPC_INVOKE_CHANNELS = [
  'settings:get',
  'settings:set',
  'settings:file-status',
  'settings:set-agent-hook-enabled',
  'settings:get-agent-hook-rows',
  'settings:set-perf-notice-off',
  'settings:update-pr-bot-author-override',
  'settings:set-active-runtime-environment-preference'
] as const

export const BACKEND_CACHE_IPC_INVOKE_CHANNELS = ['cache:getGitHub', 'cache:setGitHub'] as const

export const BACKEND_UI_JIRA_FILTER_IPC_CHANNELS = [
  'ui:getJiraQuickFilters',
  'ui:setJiraQuickFilters',
  'ui:getJiraSavedFilters',
  'ui:mutateJiraSavedFilters'
] as const

export const BACKEND_UI_IPC_INVOKE_CHANNELS = [
  'ui:get',
  'ui:set',
  'ui:patchActivityMarks',
  'ui:recordFeatureInteraction',
  ...BACKEND_UI_JIRA_FILTER_IPC_CHANNELS
] as const

export const BACKEND_ONBOARDING_IPC_INVOKE_CHANNELS = [
  'onboarding:get',
  'onboarding:getChatUiLaunchTipVariant',
  'onboarding:update'
] as const

export const BACKEND_DESKTOP_STATE_IPC_INVOKE_CHANNELS = [
  ...BACKEND_SESSION_IPC_INVOKE_CHANNELS,
  ...BACKEND_SETTINGS_IPC_INVOKE_CHANNELS,
  ...BACKEND_CACHE_IPC_INVOKE_CHANNELS,
  ...BACKEND_UI_IPC_INVOKE_CHANNELS,
  ...BACKEND_ONBOARDING_IPC_INVOKE_CHANNELS
] as const

export const BACKEND_DESKTOP_STATE_HOST_SEND_CHANNELS = [
  'agentHooks:changed',
  'settings:changed',
  'settings:file-status-changed',
  'ui:stateChanged'
] as const
