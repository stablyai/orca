// Why a layout command changed nothing.

export type LayoutRefusalCode =
  | 'workspace_not_found'
  | 'tab_not_found'
  | 'pane_not_found'
  | 'group_not_found'
  | 'invalid_params'
  | 'group_set_changed'
  | 'pane_structure_changed'
  | 'same_pane'
  | 'last_pane'
  /** Sent by older hosts only: a startPane of an unbound pane with a sleeping record. */
  | 'pane_sleeping'
  | 'pane_already_bound'
  | 'workspace_exists'
  | 'tab_exists'
  /** A create under a tab id main recorded closed, or a pane id it closed: a resend after the close. */
  | 'tab_closed'
  | 'group_exists'
  /** A window's drag-out: another tab holds the pane, or no copy binds the window's terminal. */
  | 'pane_in_other_tab'
  | 'pty_mismatch'
  | 'page_exists'
  /** A generated title without `replaceExisting` for a tab that has one: main keeps the first. */
  | 'generated_title_kept'
  /** A pinned tab named for a tab folder: pinned tabs stay out of folders. */
  | 'tab_pinned'
