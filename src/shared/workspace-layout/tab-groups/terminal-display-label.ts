import type { Tab } from './tab-types'
import type { TerminalTab } from '../terminal-tab-types'
import {
  applyPlainShellDisambiguation,
  disambiguatePlainShellTabTitles,
  resolveUnifiedTabLabel,
  type PlainShellDisambiguatedLabel
} from './tab-title-resolution'

/** Resolves a unified terminal tab's display label against its backing TerminalTab and worktree disambiguation. */
export function resolveTerminalDisplayLabel({
  tab,
  worktreeTerminalTabs,
  terminalTab,
  generatedTitlesEnabled,
  disambiguatedTitles,
  liveTitle,
  fallback = ''
}: {
  tab: Pick<
    Tab,
    | 'entityId'
    | 'label'
    | 'customLabel'
    | 'quickCommandLabel'
    | 'aiVaultTitle'
    | 'generatedLabel'
    | 'contentType'
    | 'worktreeId'
  >
  worktreeTerminalTabs?: readonly TerminalTab[]
  terminalTab?: TerminalTab | null
  generatedTitlesEnabled: boolean
  disambiguatedTitles?: ReadonlyMap<string, PlainShellDisambiguatedLabel>
  liveTitle?: string
  fallback?: string
}): string {
  const resolvedTerminal =
    terminalTab !== undefined
      ? terminalTab
      : (worktreeTerminalTabs?.find((candidate) => candidate.id === tab.entityId) ?? null)
  if (!resolvedTerminal) {
    return resolveUnifiedTabLabel(tab, generatedTitlesEnabled, fallback)
  }
  const disambiguated =
    disambiguatedTitles !== undefined
      ? disambiguatedTitles.get(resolvedTerminal.id)
      : worktreeTerminalTabs
        ? disambiguatePlainShellTabTitles(worktreeTerminalTabs, generatedTitlesEnabled).get(
            resolvedTerminal.id
          )
        : undefined
  return applyPlainShellDisambiguation(
    {
      ...resolvedTerminal,
      title: liveTitle ?? (tab.label || resolvedTerminal.title),
      customTitle: tab.customLabel ?? resolvedTerminal.customTitle,
      quickCommandLabel: tab.quickCommandLabel ?? resolvedTerminal.quickCommandLabel,
      aiVaultTitle: tab.aiVaultTitle ?? resolvedTerminal.aiVaultTitle,
      generatedTitle: tab.generatedLabel ?? resolvedTerminal.generatedTitle
    },
    generatedTitlesEnabled,
    disambiguated,
    fallback
  )
}
