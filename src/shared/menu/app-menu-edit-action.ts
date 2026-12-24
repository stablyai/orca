export type AppMenuEditAction = 'copy' | 'select-all' | 'undo' | 'redo'

export function isAppMenuEditAction(action: unknown): action is AppMenuEditAction {
  return action === 'copy' || action === 'select-all' || action === 'undo' || action === 'redo'
}
