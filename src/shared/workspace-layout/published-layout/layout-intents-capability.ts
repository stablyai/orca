// Advertise layout-owner streaming/apply as one contract: snapshot then gapless epoch/seq frames, with reply frameSeq at or after the command’s effect.
// Resubscribe on gaps/epoch changes. Params add optional fields only; new command types need a new capability because older hosts refuse them.
// Without this capability desktops retain session.tabs mirrors, which hosts still serve.
export const LAYOUT_INTENTS_RUNTIME_CAPABILITY = 'layout.intents.v1' as const

// Show held newer-service panes only when the owner supports layout.reopenHeldPanes for the desktop’s Reopen action.
export const LAYOUT_REOPEN_HELD_PANES_CAPABILITY = 'layout.reopenHeldPanes.v1' as const

// An owner that takes createEmptyGroup / closeEmptyGroup; older hosts refuse them, so desktops keep today's local pane.
export const LAYOUT_EMPTY_GROUPS_CAPABILITY = 'layout.emptyGroups.v1' as const

// Paired-desktop pure-client contract: PublishedPane.terminalHandle on remote frames, viewId-scoped layout.reportView, and full remote layout.apply.
export const LAYOUT_REMOTE_CLIENT_CAPABILITY = 'layout.remoteClient.v1' as const

// Older servers discard startPane's automatic flag, so a client must hold failed removals itself.
export const LAYOUT_AUTOMATIC_RESTORE_CAPABILITY = 'layout.automaticRestore.v1' as const

// Accepts setDrawnGroupRatios with mandatory original anchors and browser visibility checks.
export const LAYOUT_DRAWN_GROUP_RATIOS_CAPABILITY = 'layout.drawnGroupRatios.v1' as const

export const LAYOUT_MOVE_PANE_TO_TAB_CAPABILITY = 'layout.movePaneToTab.v1' as const

/** `moveTabToWorkspace` also takes terminal, chat and browser tabs, which keep their ids. */
export const LAYOUT_MOVE_TAB_TO_WORKSPACE_CAPABILITY = 'layout.moveTabToWorkspace.v1' as const

// Older servers strip openEditorTab's reuseTabId/replacePreviewTabId, so separate paired split layouts require this host capability.
export const LAYOUT_EDITOR_LIFECYCLE_TARGETS_CAPABILITY = 'layout.editorLifecycleTargets.v1'
