// Store and layout-owner main derive generated tab titles by the same rule.

import { deriveGeneratedTabTitle } from './agent-tab-title'
import { getOrcaDispatchBriefPointerDispatchId } from '../../orchestration/workers/orca-dispatch-status-prompt'
import {
  getAgentRowGeneratedTitleText,
  getOrcaDispatchTaskId,
  isOrcaDispatchPrompt,
  orchestrationLabelsMatchLiveDispatch
} from './agent-row-primary-text'
import type { AgentStatusEntry } from '../contracts/agent-status-types'

type TitleStatus = Pick<AgentStatusEntry, 'orchestration' | 'prompt'>

/** The titles of a tab a generated title must not cover or replace. */
export type GeneratedTitleTab = {
  customTitle?: string | null
  quickCommandLabel?: string | null
  generatedTitle?: string | null
  generatedTitleLeafId?: string
}

/** A user's rename or a quick command's label: a generated title never goes on such a tab. */
export function tabHasProtectedTitle(tab: GeneratedTitleTab): boolean {
  return Boolean(tab.customTitle?.trim() || tab.quickCommandLabel?.trim())
}

/** Sticky orchestration titles are replaced only when they still describe this dispatch. */
export function generatedTitleReplacesExisting(entry: TitleStatus): boolean {
  const hasMatchingOrchestrationLabels = Boolean(
    (entry.orchestration?.displayName?.trim() || entry.orchestration?.taskTitle?.trim()) &&
    orchestrationLabelsMatchLiveDispatch(entry)
  )
  const liveDispatchId = getOrcaDispatchBriefPointerDispatchId(entry.prompt)
  const stickyOrchestrationDispatchId = entry.orchestration?.dispatchId?.trim() || null
  const liveDispatchTaskId =
    !liveDispatchId && isOrcaDispatchPrompt(entry.prompt)
      ? getOrcaDispatchTaskId(entry.prompt)
      : null
  const stickyOrchestrationTaskId = entry.orchestration?.taskId?.trim() || null
  return (
    hasMatchingOrchestrationLabels ||
    Boolean(
      (liveDispatchId &&
        stickyOrchestrationDispatchId &&
        liveDispatchId !== stickyOrchestrationDispatchId) ||
      (liveDispatchTaskId &&
        stickyOrchestrationTaskId &&
        liveDispatchTaskId !== stickyOrchestrationTaskId)
    )
  )
}

/** The text a status's title is derived from: a dispatch's task, not its preamble. */
export function generatedTitleSourceText(entry: TitleStatus): string {
  return isOrcaDispatchPrompt(entry.prompt) ? getAgentRowGeneratedTitleText(entry) : entry.prompt
}

export function generatedTabTitleForStatus(
  entry: TitleStatus,
  tab: GeneratedTitleTab,
  leafId?: string
): { title: string; replaceExisting: boolean } | null {
  if (tabHasProtectedTitle(tab)) {
    return null
  }
  const replaceExisting = generatedTitleReplacesExisting(entry)
  const existing = tab.generatedTitle?.trim()
  if (existing && !replaceExisting) {
    return null
  }
  const source = generatedTitleSourceText(entry)
  const title = source.length > 0 ? deriveGeneratedTabTitle(source) : null
  return title && (title !== existing || tab.generatedTitleLeafId !== leafId)
    ? { title, replaceExisting }
    : null
}
