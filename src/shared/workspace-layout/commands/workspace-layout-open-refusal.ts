import type { LayoutApplyReply } from '../workspace-layout-command-types'

type LayoutApplyRefusalCode = Extract<LayoutApplyReply, { ok: false }>['code']

/**
 * Whether main refusing a tab open with this code shows the open placed nothing and that no other
 * tab or page holds its ids. `tab_exists` and `page_exists` say main already holds an id, so a tab
 * may still show under it; codes no open is refused with count as unknown. Every code is listed,
 * so a new one must be judged here.
 */
const OPEN_REFUSAL_SHOWS_ABSENCE: Record<LayoutApplyRefusalCode, boolean> = {
  workspace_not_found: true,
  group_not_found: true,
  pane_not_found: true,
  invalid_params: true,
  group_exists: true,
  tab_exists: false,
  page_exists: false,
  tab_closed: false,
  tab_not_found: false,
  group_set_changed: false,
  pane_structure_changed: false,
  same_pane: false,
  last_pane: false,
  pane_sleeping: false,
  pane_already_bound: false,
  workspace_exists: false,
  pane_in_other_tab: false,
  pty_mismatch: false,
  generated_title_kept: false,
  host_not_owned: false,
  other_partition: false,
  wsl_move_in_progress: false
}

const showsAbsence = new Map<string, boolean>(Object.entries(OPEN_REFUSAL_SHOWS_ABSENCE))

/** Whether this refusal of an open means no tab will appear under its ids; false for any other code. */
export function isLayoutOpenAbsenceRefusal(code: string): boolean {
  return showsAbsence.get(code) === true
}
