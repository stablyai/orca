import type { AiVaultSessionTitle } from '../../ai-vault/contracts/ai-vault-session-title'
import type { Tab } from './tab-types'
import type { TerminalTab } from '../terminal-tab-types'
import { parsePiCompatibleTitleLabel } from '../../agent-status/title/providers/pi-compatible-synthetic-title'
import { isMeaningfulOpenCodeTerminalTitle } from '../../agent-status/title/providers/opencode-terminal-title'
import {
  extractFolderTitle,
  resolveMeaningfulShellOscTitle,
  stripLeadingShellSpinner
} from '../../agent-status/presentation/plain-shell-title'
import { splitWorktreeIdForFilesystem } from '../../worktree/id'

export type TabNameSources = {
  /** A name the user typed into the tab. */
  customTitle?: string | null
  quickCommandLabel?: string | null
  /** The program's own terminal title right now. */
  liveTitle: string
  /** The agent session's title, already checked to belong to this tab's session. */
  sessionTitle?: Pick<AiVaultSessionTitle, 'title' | 'kind'> | null
  generatedTitle?: string | null
}

type PlainShellTabFallbackSources = {
  defaultTitle?: string | null
  launchAgent?: TerminalTab['launchAgent']
  startupCwd?: string | null
  worktreeId?: string | null
}

type ResolvedPlainShellTitle = {
  title: string
  isPlainShellFolder: boolean
}

const DEFAULT_TERMINAL_ORDINAL_RE = /^Terminal (\d+)$/

export function parseTerminalDefaultOrdinal(
  defaultTitle: string | null | undefined
): number | null {
  const match = DEFAULT_TERMINAL_ORDINAL_RE.exec(defaultTitle?.trim() ?? '')
  if (!match) {
    return null
  }
  const ordinal = Number(match[1])
  return Number.isSafeInteger(ordinal) && ordinal >= 1 ? ordinal : null
}

/** Matches a plain-shell folder label ("orca") or its display-only disambiguated form ("orca · 2"). */
export function parsePlainShellFolderLabelOrdinal(
  title: string | null | undefined,
  folderTitle: string
): { matches: boolean; ordinal: number | null } {
  const trimmed = title?.trim() ?? ''
  const folder = folderTitle.trim()
  if (!trimmed || !folder) {
    return { matches: false, ordinal: null }
  }
  const trimmedLower = trimmed.toLowerCase()
  const folderLower = folder.toLowerCase()
  if (trimmedLower === folderLower) {
    return { matches: true, ordinal: null }
  }
  const prefix = `${folderLower} · `
  if (!trimmedLower.startsWith(prefix)) {
    return { matches: false, ordinal: null }
  }
  const rest = trimmed.slice(prefix.length)
  if (!/^\d+$/.test(rest)) {
    return { matches: false, ordinal: null }
  }
  const ordinal = Number(rest)
  return Number.isSafeInteger(ordinal) && ordinal >= 2
    ? { matches: true, ordinal }
    : { matches: false, ordinal: null }
}

function terminalTabFolderTitle(sources: PlainShellTabFallbackSources): string {
  const folderPath =
    sources.startupCwd?.trim() ||
    splitWorktreeIdForFilesystem(sources.worktreeId ?? '')?.worktreePath
  return extractFolderTitle(folderPath)
}

export function piTerminalTabLabel(
  tab: PlainShellTabFallbackSources,
  agentType: string | null | undefined,
  liveTitle: string
): ReturnType<typeof parsePiCompatibleTitleLabel> {
  return agentType === 'pi' || agentType === 'omp'
    ? parsePiCompatibleTitleLabel(liveTitle, terminalTabFolderTitle(tab))
    : null
}

function resolvePlainShellFallbackTitle(
  liveTitle: string,
  sources: PlainShellTabFallbackSources,
  fallback: string
): ResolvedPlainShellTitle {
  const defaultTitle = sources.defaultTitle?.trim() || undefined
  const strippedLiveTitle = stripLeadingShellSpinner(liveTitle)
  if (
    resolveMeaningfulShellOscTitle(strippedLiveTitle, defaultTitle) ||
    // Keep bare agent status glyphs (e.g. "✳") intact so they are not mistaken for a plain shell.
    (liveTitle.length > 0 && strippedLiveTitle.length === 0)
  ) {
    return { title: liveTitle, isPlainShellFolder: false }
  }
  if (!sources.launchAgent) {
    const folderTitle = terminalTabFolderTitle(sources)
    if (folderTitle) {
      return { title: folderTitle, isPlainShellFolder: true }
    }
  }
  return { title: liveTitle || fallback, isPlainShellFolder: false }
}

/** The one name order every tab and agent-row surface uses; '' leaves the plain live title to the caller. */
export function resolveTabNameSource(
  sources: TabNameSources,
  generatedTitlesEnabled: boolean
): string {
  const sessionTitle = sources.sessionTitle?.title.trim() ?? ''
  // Why: a quick-command label only names the tab until the session has a name of its own (a rename or
  // a provider-generated name); a first-prompt stand-in does not replace it. A typed tab name wins over both.
  const sessionNamed = sources.sessionTitle?.kind === 'named'
  return (
    sources.customTitle?.trim() ||
    (isMeaningfulOpenCodeTerminalTitle(sources.liveTitle) ? sources.liveTitle : '') ||
    (sessionNamed ? sessionTitle : '') ||
    sources.quickCommandLabel?.trim() ||
    sessionTitle ||
    (generatedTitlesEnabled ? sources.generatedTitle?.trim() : '') ||
    ''
  )
}

type ResolvableTerminalTab = Pick<
  TerminalTab,
  'quickCommandLabel' | 'aiVaultTitle' | 'generatedTitle' | 'title'
> & {
  customTitle?: string | null
} & PlainShellTabFallbackSources

function resolveTerminalTabTitleResult(
  tab: ResolvableTerminalTab,
  generatedTitlesEnabled: boolean,
  fallback = ''
): ResolvedPlainShellTitle {
  const liveTitle = tab.title?.trim() ?? ''
  const named = resolveTabNameSource(
    {
      customTitle: tab.customTitle,
      quickCommandLabel: tab.quickCommandLabel,
      liveTitle,
      sessionTitle: tab.aiVaultTitle,
      generatedTitle: tab.generatedTitle
    },
    generatedTitlesEnabled
  )
  if (named) {
    return { title: named, isPlainShellFolder: false }
  }
  return resolvePlainShellFallbackTitle(liveTitle, tab, fallback)
}

export function resolveTerminalTabTitle(
  tab: ResolvableTerminalTab,
  generatedTitlesEnabled: boolean,
  fallback = ''
): string {
  return resolveTerminalTabTitleResult(tab, generatedTitlesEnabled, fallback).title
}

export type PlainShellDisambiguationTab = ResolvableTerminalTab &
  Pick<TerminalTab, 'id' | 'createdAt'>

export type PlainShellDisambiguatedLabel = {
  /** The display-only label to show (e.g. "orca" or "orca · 2"). */
  label: string
  /** Underlying folder title used to preserve the suffix across live bare-shell titles. */
  baseTitle: string
}

/**
 * Display-only labels for colliding plain-shell tabs in one worktree ("orca", "orca · 2", …).
 * Ordinals are stable across reorder, close, and sibling changes (from `defaultTitle` "Terminal N"
 * with creation-order fallback), while the suffix appears only while a collision exists.
 */
export function disambiguatePlainShellTabTitles(
  tabs: readonly PlainShellDisambiguationTab[],
  generatedTitlesEnabled: boolean
): Map<string, PlainShellDisambiguatedLabel> {
  const byFolderKey = new Map<string, { tab: PlainShellDisambiguationTab; folderTitle: string }[]>()
  for (const tab of tabs) {
    const resolved = resolveTerminalTabTitleResult(tab, generatedTitlesEnabled, tab.title)
    if (!resolved.isPlainShellFolder) {
      continue
    }
    const key = resolved.title.toLowerCase()
    const bucket = byFolderKey.get(key)
    if (bucket) {
      bucket.push({ tab, folderTitle: resolved.title })
    } else {
      byFolderKey.set(key, [{ tab, folderTitle: resolved.title }])
    }
  }
  const labels = new Map<string, PlainShellDisambiguatedLabel>()
  for (const entries of byFolderKey.values()) {
    if (entries.length < 2) {
      continue
    }
    const ordered = [...entries].sort(
      (a, b) => a.tab.createdAt - b.tab.createdAt || a.tab.id.localeCompare(b.tab.id)
    )
    const usedOrdinals = new Set<number>()
    const assigned = new Map<string, number>()
    for (const { tab } of ordered) {
      const ordinal = parseTerminalDefaultOrdinal(tab.defaultTitle)
      if (ordinal !== null && !usedOrdinals.has(ordinal)) {
        usedOrdinals.add(ordinal)
        assigned.set(tab.id, ordinal)
      }
    }
    let nextOrdinal = 1
    for (const { tab, folderTitle } of ordered) {
      let ordinal = assigned.get(tab.id)
      if (ordinal === undefined) {
        while (usedOrdinals.has(nextOrdinal)) {
          nextOrdinal += 1
        }
        ordinal = nextOrdinal
        usedOrdinals.add(ordinal)
      }
      labels.set(tab.id, {
        label: ordinal === 1 ? folderTitle : `${folderTitle} · ${ordinal}`,
        baseTitle: folderTitle
      })
    }
  }
  return labels
}

/**
 * Resolves a terminal tab's display title, keeping a precomputed disambiguation label whenever the
 * live title still resolves to the same plain-shell folder (e.g. "Terminal 2" → "zsh" → "pwsh.exe")
 * and dropping it as soon as a meaningful command, agent title, or rename takes over.
 */
export function applyPlainShellDisambiguation(
  tab: ResolvableTerminalTab,
  generatedTitlesEnabled: boolean,
  disambiguated: PlainShellDisambiguatedLabel | undefined,
  fallback = ''
): string {
  const resolved = resolveTerminalTabTitleResult(tab, generatedTitlesEnabled, fallback)
  if (
    disambiguated &&
    resolved.isPlainShellFolder &&
    resolved.title.toLowerCase() === disambiguated.baseTitle.toLowerCase()
  ) {
    return disambiguated.label
  }
  return resolved.title
}

export function resolveUnifiedTabLabel(
  tab:
    | (Pick<
        Tab,
        'customLabel' | 'quickCommandLabel' | 'aiVaultTitle' | 'generatedLabel' | 'label'
      > &
        Partial<Pick<Tab, 'contentType' | 'worktreeId'>> &
        PlainShellTabFallbackSources)
    | undefined,
  generatedTitlesEnabled: boolean,
  fallback = ''
): string {
  const liveLabel = tab?.label?.trim() ?? ''
  const named = resolveTabNameSource(
    {
      customTitle: tab?.customLabel,
      quickCommandLabel: tab?.quickCommandLabel,
      liveTitle: liveLabel,
      sessionTitle: tab?.aiVaultTitle,
      generatedTitle: tab?.generatedLabel
    },
    generatedTitlesEnabled
  )
  if (named) {
    return named
  }
  if (tab?.contentType === 'terminal') {
    return resolvePlainShellFallbackTitle(liveLabel, tab, fallback).title
  }
  return liveLabel || fallback
}
