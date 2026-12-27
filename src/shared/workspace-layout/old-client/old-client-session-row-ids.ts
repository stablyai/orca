// Preserve published session.tabs row IDs so older clients retain keys and selections (wire rule 3).

import { agentSessionRowId } from '../../agent-session/view/structured-agent-session-host-tab-id'
import type { LayoutTab } from '../workspace-layout-model'

export const TERMINAL_ROW_SEPARATOR = '::'
export const AGENT_SESSION_ROW_PREFIX = 'agent-session:'
export { agentSessionRowId }

/** One row per pane: `<terminal id>::<pane id>`, as the window and headless publishers write it. */
export function terminalRowId(entityId: string, leafId: string): string {
  return `${entityId}${TERMINAL_ROW_SEPARATOR}${leafId}`
}

export function publishedTabOrderId(tab: LayoutTab): string {
  return tab.kind === 'agent-session' ? agentSessionRowId(tab.entityId, tab.id) : tab.id
}
