export type AppMenuSelectionAction = 'copy' | 'select-all' | 'undo' | 'redo'

/** The WebContents method behind each action, which is also its macOS responder selector. */
export const APP_MENU_SELECTION_ACTION_METHODS = {
  copy: 'copy',
  'select-all': 'selectAll',
  undo: 'undo',
  redo: 'redo'
} as const satisfies Record<AppMenuSelectionAction, string>

export function isAppMenuSelectionAction(action: unknown): action is AppMenuSelectionAction {
  return typeof action === 'string' && Object.hasOwn(APP_MENU_SELECTION_ACTION_METHODS, action)
}
