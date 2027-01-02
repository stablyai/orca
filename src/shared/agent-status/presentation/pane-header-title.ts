import type { AgentStatusEntry, AgentType } from '../contracts/agent-status-types'
import type { AiVaultSessionTitle } from '../../ai-vault/contracts/ai-vault-session-title'
import { aiVaultTitleOfSession } from '../../ai-vault/contracts/ai-vault-session-title'
import { getRuntimePathBasename } from '../../file-access/cross-platform-path'
import { clipAtWord, sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import {
  generatedTitleReplacesExisting,
  generatedTitleSourceText
} from './agent-generated-tab-title-rules'
import { conversationNameFromLiveTitle } from './agent-row-conversation-name'
import {
  getAgentPromptLabel,
  getAgentRowPrimaryText,
  orchestrationLabelsMatchLiveDispatch
} from './agent-row-primary-text'
import {
  deriveGeneratedTabTitle,
  firstNumberedItemText,
  GENERATED_TAB_TITLE_MAX_LENGTH,
  GENERATED_TAB_TITLE_SOURCE_SCAN_LIMIT,
  LEADING_CLAUSE_PUNCT_RE,
  NOT_AFTER_ABBREVIATION_SOURCE
} from './agent-tab-title'
import { formatAgentTypeLabel } from './agent-type-label'
import {
  extractFolderTitle,
  isBareShellTitle,
  isNonMeaningfulTerminalTitle,
  resolveMeaningfulShellOscTitle,
  stripLeadingShellSpinner
} from './plain-shell-title'

type PaneHeaderTitleSource =
  | 'rename'
  | 'orchestration'
  | 'conversation'
  | 'prompt'
  | 'agent'
  | 'shell-title'
  | 'folder'
  | 'fallback'

export type PaneHeaderTitleResult = {
  title: string
  subLabel: string
  source: PaneHeaderTitleSource
}

type PaneHeaderTitleStatus = Pick<
  AgentStatusEntry,
  'agentType' | 'prompt' | 'orchestration' | 'terminalTitle'
> & {
  providerSession?: Pick<NonNullable<AgentStatusEntry['providerSession']>, 'id'> | null
}

/** Per-pane inputs only; never reads tab-wide customTitle, generatedTitle, quickCommandLabel, or title. */
type PaneHeaderTitleSources = {
  userTitle?: string | null
  /** Live OSC title for this pane; null explicitly suppresses fallback to agentStatus.terminalTitle. */
  oscTitle?: string | null
  agentStatus?: PaneHeaderTitleStatus | null
  agentType?: AgentType | null
  /** Verified against this pane's agentType and providerSession.id before use. */
  sessionTitle?: AiVaultSessionTitle | null
  structuredChatName?: string | null
  /** Prior rule-3 conversation name for this pane, retained across later prompts unless a new dispatch supersedes it. */
  previousConversationName?: string | null
  autoGenerateTitle?: boolean
  folderPath?: string | null
  shellName?: string | null
  defaultTitle?: string | null
}

const FALLBACK_TITLE = 'Terminal'
const WINDOWS_SHELL_EXT_RE = /\.(?:exe|cmd|bat|ps1)$/i
const PROMPT_CLAUSE_SPLIT_RE = new RegExp(
  String.raw`(?:${NOT_AFTER_ABBREVIATION_SOURCE}\.|[!?;])(?:\s|$)|[\u3002\uFF61\uFF01\uFF1F\uFF1B\n\r\u2028\u2029]`,
  'u'
)

function extractShellDisplayName(value: string): string {
  const unquoted = value.trim().replace(/^["']|["']$/g, '')
  if (!unquoted) {
    return ''
  }
  const base = getRuntimePathBasename(unquoted) || unquoted
  const withoutLoginDash = base.startsWith('-') ? base.slice(1) : base
  return withoutLoginDash.replace(WINDOWS_SHELL_EXT_RE, '').trim()
}

function promptFirstClauseTitle(prompt: string): string | null {
  const preview = sliceAtCodeUnitLimit(prompt, GENERATED_TAB_TITLE_SOURCE_SCAN_LIMIT)
  const label = getAgentPromptLabel(preview)
  if (!label) {
    return null
  }
  const firstClause = firstNumberedItemText(label)
    .replace(LEADING_CLAUSE_PUNCT_RE, '')
    .split(PROMPT_CLAUSE_SPLIT_RE)[0]
    ?.trim()
  return firstClause ? clipAtWord(firstClause, GENERATED_TAB_TITLE_MAX_LENGTH) : null
}

function resolvePromptTitle(
  status: PaneHeaderTitleStatus,
  autoGenerateTitle: boolean
): string | null {
  const sourceText = generatedTitleSourceText(status)
  if (!sourceText.trim()) {
    return null
  }
  return autoGenerateTitle
    ? deriveGeneratedTabTitle(sourceText)
    : promptFirstClauseTitle(sourceText)
}

function nonRepeatingSubLabel(
  title: string,
  candidates: readonly (string | null | undefined)[]
): string {
  const titleLower = title.trim().toLowerCase()
  for (const candidate of candidates) {
    const trimmed = candidate?.trim()
    if (trimmed && trimmed.toLowerCase() !== titleLower) {
      return trimmed
    }
  }
  return ''
}

/** The agent's own conversation or session name, from the most to the least certain source. */
function agentConversationName(
  sources: PaneHeaderTitleSources,
  status: PaneHeaderTitleStatus | null,
  agentType: AgentType | null,
  paneOscTitle: string,
  defaultTitle: string | undefined
): string | undefined {
  const structuredChatName = sources.structuredChatName?.trim()
  if (structuredChatName) {
    return structuredChatName
  }
  const providerSessionId = status?.providerSession?.id?.trim() || undefined
  const sessionTitle = aiVaultTitleOfSession(sources.sessionTitle, agentType, providerSessionId)
  const matchedSessionTitle = sessionTitle?.title.trim()
  if (matchedSessionTitle) {
    return matchedSessionTitle
  }
  if (paneOscTitle.trim()) {
    // OpenCode flips its leading glyph between braille spinner and U+25A3 (▣) on working→idle.
    const normalizedOscTitle =
      agentType === 'opencode' || agentType === 'opencode2'
        ? paneOscTitle.trim().replace(/^\u25a3\s+/, '')
        : paneOscTitle
    const liveName = conversationNameFromLiveTitle(
      normalizedOscTitle,
      agentType,
      formatAgentTypeLabel(agentType).toLowerCase(),
      defaultTitle
    )
    if (liveName && !isNonMeaningfulTerminalTitle(liveName, defaultTitle)) {
      return liveName
    }
  }
  const previousName = sources.previousConversationName?.trim()
  return previousName && !(status && generatedTitleReplacesExisting(status))
    ? previousName
    : undefined
}

type NamedPane = Pick<PaneHeaderTitleResult, 'title' | 'source'>

function nameAgentPane(
  sources: PaneHeaderTitleSources,
  status: PaneHeaderTitleStatus | null,
  agentType: AgentType | null,
  agentLabel: string,
  paneOscTitle: string,
  defaultTitle: string | undefined
): NamedPane {
  if (status && orchestrationLabelsMatchLiveDispatch(status)) {
    const taskTitle = getAgentRowPrimaryText(status).trim()
    if (taskTitle) {
      return { title: taskTitle, source: 'orchestration' }
    }
  }
  const name = agentConversationName(sources, status, agentType, paneOscTitle, defaultTitle)
  if (name) {
    return { title: name, source: 'conversation' }
  }
  const promptTitle = status && resolvePromptTitle(status, sources.autoGenerateTitle === true)
  if (promptTitle) {
    return { title: promptTitle, source: 'prompt' }
  }
  return { title: agentLabel, source: 'agent' }
}

function nameShellPane(
  shellOscTitle: string,
  folderName: string,
  defaultTitle: string | undefined
): NamedPane {
  const shellTitle = resolveMeaningfulShellOscTitle(shellOscTitle, defaultTitle)
  if (shellTitle) {
    return { title: shellTitle, source: 'shell-title' }
  }
  return folderName
    ? { title: folderName, source: 'folder' }
    : { title: FALLBACK_TITLE, source: 'fallback' }
}

/** A pane's own rename wins; otherwise an agent pane and a shell pane each have their own order. */
export function resolvePaneHeaderTitle(sources: PaneHeaderTitleSources): PaneHeaderTitleResult {
  const status = sources.agentStatus ?? null
  const effectiveAgentType = sources.agentType ?? status?.agentType ?? null
  const isAgentPane = Boolean(effectiveAgentType || status || sources.structuredChatName?.trim())
  const defaultTitle = sources.defaultTitle?.trim() || undefined
  const paneOscTitle =
    sources.oscTitle !== undefined ? (sources.oscTitle ?? '') : (status?.terminalTitle ?? '')
  const normalizedShellOscTitle = stripLeadingShellSpinner(paneOscTitle)
  const folderName = extractFolderTitle(sources.folderPath)
  const shellLabel =
    extractShellDisplayName(sources.shellName ?? '') ||
    (isBareShellTitle(normalizedShellOscTitle)
      ? extractShellDisplayName(normalizedShellOscTitle)
      : '')

  const agentLabel = isAgentPane ? formatAgentTypeLabel(effectiveAgentType) : ''
  const userTitle = sources.userTitle?.trim()
  const { title, source }: NamedPane = userTitle
    ? { title: userTitle, source: 'rename' }
    : isAgentPane
      ? nameAgentPane(sources, status, effectiveAgentType, agentLabel, paneOscTitle, defaultTitle)
      : nameShellPane(normalizedShellOscTitle, folderName, defaultTitle)
  const subLabels = isAgentPane ? [agentLabel] : [folderName, shellLabel]
  return { title, subLabel: nonRepeatingSubLabel(title, subLabels), source }
}
