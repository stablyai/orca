import { agentCopyBase } from '../../agent-launch/catalog/agent-copies'
import type { LayoutTerminalCreation } from '../workspace-layout-model'
import { omitStoredFields, withoutKey } from '../persistence/stored-record-fields'

/** A tab's launch is a fallback only for a sole pane. Never lend a copy to a sibling. */
export function terminalPaneLaunch(tab: LayoutTerminalCreation, leafId: string, sole: boolean) {
  const copy = tab.launchAgentCopiesByLeafId
    ? tab.launchAgentCopiesByLeafId[leafId]
    : sole
      ? tab.launchAgentCopy
      : undefined
  const agent = (copy && agentCopyBase(copy)) || (sole ? tab.launchAgent : undefined)
  return {
    ...(copy ? { launchAgentCopy: copy } : {}),
    ...(agent ? { launchAgent: agent } : {})
  }
}

/** An ended agent's launch leaves with it: its own pane's when named, else a sole pane's. */
export function withoutEndedLaunch<T extends LayoutTerminalCreation>(
  tab: T,
  leafId: string | undefined,
  sole: boolean
): T {
  const kept = { ...tab }
  delete kept.launchAgent
  delete kept.launchAgentCopy
  if (leafId && tab.launchAgentCopiesByLeafId?.[leafId]) {
    return {
      ...kept,
      launchAgentCopiesByLeafId: withoutKey(tab.launchAgentCopiesByLeafId, leafId)
    }
  }
  if (!leafId && sole) {
    delete kept.launchAgentCopiesByLeafId
  }
  return kept
}

export function withoutPaneLaunch(
  tab: LayoutTerminalCreation,
  leafId: string
): LayoutTerminalCreation {
  const copies = tab.launchAgentCopiesByLeafId
  if (!copies?.[leafId]) {
    return tab
  }
  const kept =
    copies[leafId] === tab.launchAgentCopy
      ? omitStoredFields(tab, ['launchAgent', 'launchAgentCopy'])
      : tab
  return { ...kept, launchAgentCopiesByLeafId: withoutKey(copies, leafId) }
}
