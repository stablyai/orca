import { isWebTerminalSurfaceTabId } from '../../workspace-layout/terminal-surface-id'
import {
  isValidHostTerminalTabId,
  isValidTerminalTabId
} from '../../workspace-layout/terminal-surfaces/terminal-tab-id'

const MAX_SURFACE_TAB_ID_LENGTH = 512

/** Use the host tab ID prefix for pane keys; web-surface IDs would decode as another tab. */
export function isAgentSessionSurfaceTabId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_SURFACE_TAB_ID_LENGTH &&
    isValidHostTerminalTabId(value)
  )
}

/** Existing persisted chat tabs may predate draft-namespace reservation and stay readable across upgrades. */
export function isStoredAgentSessionSurfaceTabId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_SURFACE_TAB_ID_LENGTH &&
    isValidTerminalTabId(value) &&
    !isWebTerminalSurfaceTabId(value)
  )
}
