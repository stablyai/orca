import type { PersistedUIState } from '../../orca-profiles/persisted-ui-state-types'
import { BOT_SIDEBAR_FOLDER_GROUP_PREFIX } from '../../bots/bot-sidebar-folders'
import { BOT_SIDEBAR_GROUP_FOLD_PREFIX } from '../../bots/bot-sidebar-group-folds'

// Pairing-local views use each client’s host catalog/viewport; forwarding them would overwrite another client’s choices.
// Strip on ui.set and pin local values on ui.get.
export const PAIRING_LOCAL_UI_FIELDS = [
  // Host keys are client-relative (desktop means another machine); older hosts reject this key.
  'automationHostFilter',
  // Except for the host's own phone, which shows the host's view (isHostOwnPhone, client-ui.ts).
  'hideWorkspacesFromOtherDevices',
  // Multi-window pop-out is desktop-local; older hosts reject the unknown key.
  'hidePoppedOutWorkspaces',
  'manualRepoOrder',
  'workspaceHostOrder',
  // A phone-width browser and a desktop window each choose their own left sidebar, and old hosts reject the unknown key.
  'sidebarOpen',
  // UI zoom scales the window it is set in; a browser's choice would rescale the desktop's windows.
  'uiZoomLevel',
  // Secondary-window native chat text size override; old hosts reject unknown keys on ui.set.
  'nativeChatFontSize',
  // Activity bar placement is a per-viewport layout choice like sidebarOpen; older hosts reject the new key.
  'activityBarPosition',
  'activityBarOrder',
  'activityBarBotOrder',
  'activityBarHidden',
  // Sidebar model badges are a client display choice; older hosts reject the new key.
  'showAgentModels',
  // Agent View filters and presentation belong to each client's host catalog and viewport.
  'agentsVisibleHostIds',
  'agentsFilterRepoIds',
  'agentsHideWorkspacesFromOtherDevices',
  'agentsHideAutomationGeneratedWorkspaces',
  'agentsHideCliCreatedWorkspaces',
  // Bots run on this computer; old hosts reject the unknown key.
  'hideBotCreatedWorkspaces',
  'botSidebarView',
  'botSidebarFolders',
  'botsVisibleHostIds',
  'botChatFolds',
  'botItemActivityMarks',
  'activityMarkSeeds',
  'agentsShowChildAgents',
  'agentsCompactMode',
  'agentsShowSearch',
  'agentsReadFilter',
  'agentsGroupBy',
  'activityInboxStatusFilter',
  'activityClearedAtByPaneKey',
  'manuallyUnreadTurnsByPaneKey',
  // Teammates' own marks stay on the host; the owner's devices have no use for them.
  'teammateActivityMarks',
  // The moved-to-WSL list belongs to the desktop that ran the move; hosts' strict ui.set rejects both.
  'wslMovedSectionCollapsed',
  'hiddenWslMovedProjectKeys',
  // Host ids are client-relative, like agentsVisibleHostIds; older hosts reject this key.
  'usageMachine'
] as const satisfies readonly (keyof PersistedUIState)[]

export type PairingLocalUiField = (typeof PAIRING_LOCAL_UI_FIELDS)[number]

// Omit pairing-local fields from host response types so accidental reads fail compilation.
export type PairedUiState = Omit<PersistedUIState, PairingLocalUiField>

const PAIRING_LOCAL_UI_FIELD_SET: ReadonlySet<string> = new Set(PAIRING_LOCAL_UI_FIELDS)

export function isPairingLocalCollapsedGroup(key: string): boolean {
  return (
    key.startsWith(BOT_SIDEBAR_FOLDER_GROUP_PREFIX) || key.startsWith(BOT_SIDEBAR_GROUP_FOLD_PREFIX)
  )
}

export function mergePairedCollapsedGroups(
  local: readonly string[],
  incoming: readonly string[]
): string[] {
  return [...sharedCollapsedGroups(incoming), ...local.filter(isPairingLocalCollapsedGroup)]
}

export function sharedCollapsedGroups(keys: readonly string[]): string[] {
  return keys.filter((key) => !isPairingLocalCollapsedGroup(key))
}

// Accept arbitrary objects because ui.set’s Zod-inferred optionality differs from persisted state.
export function omitPairingLocalUiFields<T extends object>(state: T): Omit<T, PairingLocalUiField> {
  return Object.fromEntries(
    Object.entries(state).filter(([key]) => !PAIRING_LOCAL_UI_FIELD_SET.has(key))
  ) as Omit<T, PairingLocalUiField>
}
