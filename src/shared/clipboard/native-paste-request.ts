/** Main issues an id with each app-menu paste; a dashboard popout must return it to run native paste. */
export type AppMenuPasteRequest = { nativePasteRequestId?: string }

export type NativePasteOptions = AppMenuPasteRequest & { mode?: 'paste' | 'paste-and-match-style' }
