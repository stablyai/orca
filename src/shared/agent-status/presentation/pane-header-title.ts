import type { AgentStatusEntry, AgentType } from '../contracts/agent-status-types'
import type { AiVaultSessionTitle } from '../../ai-vault/contracts/ai-vault-session-title'
import { aiVaultTitleOfSession } from '../../ai-vault/contracts/ai-vault-session-title'
import { getRuntimePathBasename } from '../../file-access/cross-platform-path'
import { clipAtWord, sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import {
  generatedTitleReplacesExisting,
  generatedTitleSourceText
} from './agent-generated-tab-title-rules'
import { parsePiCompatibleTitleLabel } from '../title/providers/pi-compatible-synthetic-title'
import { conversationNameFromLiveTitle } from './agent-row-conversation-name'
import {
  getAgentPromptLabel,
  getAgentRowPrimaryText,
  orchestrationLabelsMatchLiveDispatch
} from './agent-row-primary-text'
import {
  deriveGeneratedTabTitle,
  GENERATED_TAB_TITLE_MAX_LENGTH,
  GENERATED_TAB_TITLE_SOURCE_SCAN_LIMIT,
  LEADING_CLAUSE_PUNCT_RE
} from './agent-tab-title'
import { formatAgentTypeLabel } from './agent-type-label'
import {
  extractFolderTitle,
  isBareShellTitle,
  isNonMeaningfulTerminalTitle,
  resolveMeaningfulShellOscTitle,
  stripLeadingShellSpinner
} from './plain-shell-title'

export type PaneHeaderTitleSource =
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

export type PaneHeaderTitleStatus = Pick<
  AgentStatusEntry,
  'agentType' | 'prompt' | 'orchestration' | 'terminalTitle'
> & {
  providerSession?: Pick<NonNullable<AgentStatusEntry['providerSession']>, 'id'> | null
}

/** Per-pane inputs only; never reads tab-wide customTitle, generatedTitle, quickCommandLabel, or title. */
export type PaneHeaderTitleSources = {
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
const PROMPT_CLAUSE_SPLIT_RE =
  /(?:[.!?;](?:\s|$)|[\u3002\uFF61\uFF01\uFF1F\uFF1B\n\r\u2028\u2029])/u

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
  const firstClause = label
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

export function resolvePaneHeaderTitle(sources: PaneHeaderTitleSources): PaneHeaderTitleResult {
  const status = sources.agentStatus ?? null
  const effectiveAgentType = sources.agentType ?? status?.agentType ?? null
  const structuredChatName = sources.structuredChatName?.trim() || ''
  const isAgentPane = Boolean(effectiveAgentType || status || structuredChatName)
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

  const makeResult = (title: string, source: PaneHeaderTitleSource): PaneHeaderTitleResult => ({
    title,
    subLabel: isAgentPane
      ? nonRepeatingSubLabel(title, [formatAgentTypeLabel(effectiveAgentType)])
      : nonRepeatingSubLabel(title, [folderName, shellLabel]),
    source
  })

  // 1. User's pane rename
  const userTitle = sources.userTitle?.trim()
  if (userTitle) {
    return makeResult(userTitle, 'rename')
  }

  if (isAgentPane) {
    // 2. Orchestration task
    if (status && orchestrationLabelsMatchLiveDispatch(status)) {
      const orchestrationTitle = getAgentRowPrimaryText(status).trim()
      if (orchestrationTitle) {
        return makeResult(orchestrationTitle, 'orchestration')
      }
    }

    // 3. Agent's own conversation / session name
    if (structuredChatName) {
      return makeResult(structuredChatName, 'conversation')
    }

    const providerSessionId = status?.providerSession?.id?.trim() || undefined
    const matchedSessionTitle = aiVaultTitleOfSession(
      sources.sessionTitle,
      effectiveAgentType,
      providerSessionId
    )?.title.trim()
    if (matchedSessionTitle) {
      return makeResult(matchedSessionTitle, 'conversation')
    }

    const agentLabel = formatAgentTypeLabel(effectiveAgentType)
    const piTitle =
      effectiveAgentType === 'pi' || effectiveAgentType === 'omp'
        ? parsePiCompatibleTitleLabel(paneOscTitle, folderName)
        : null
    if (piTitle && !piTitle.folderOnly) {
      return makeResult(piTitle.label, 'conversation')
    }
    if (!piTitle && paneOscTitle.trim()) {
      // OpenCode flips its leading glyph between braille spinner and U+25A3 (▣) on working→idle.
      const normalizedOscTitle =
        effectiveAgentType === 'opencode' || effectiveAgentType === 'opencode2'
          ? paneOscTitle.trim().replace(/^\u25a3\s+/, '')
          : paneOscTitle
      const liveConversationName = conversationNameFromLiveTitle(
        normalizedOscTitle,
        effectiveAgentType,
        agentLabel.toLowerCase(),
        defaultTitle
      )
      if (
        liveConversationName &&
        !isNonMeaningfulTerminalTitle(liveConversationName, defaultTitle)
      ) {
        return makeResult(liveConversationName, 'conversation')
      }
    }

    const stickyConversationName = sources.previousConversationName?.trim()
    if (stickyConversationName && !(status && generatedTitleReplacesExisting(status))) {
      return makeResult(stickyConversationName, 'conversation')
    }

    // 4. Title made from this pane's own prompt
    if (status) {
      const promptTitle = resolvePromptTitle(status, sources.autoGenerateTitle === true)
      if (promptTitle && !(piTitle?.folderOnly && promptTitle === agentLabel)) {
        return makeResult(promptTitle, 'prompt')
      }
    }

    if (piTitle?.folderOnly) {
      return makeResult(piTitle.label, 'folder')
    }

    // 5. Agent name
    return makeResult(agentLabel, 'agent')
  }

  // 6. Meaningful shell title
  const shellTitle = resolveMeaningfulShellOscTitle(normalizedShellOscTitle, defaultTitle)
  if (shellTitle) {
    return makeResult(shellTitle, 'shell-title')
  }

  // 7. Folder name
  if (folderName) {
    return makeResult(folderName, 'folder')
  }

  // 8. Fallback
  return makeResult(FALLBACK_TITLE, 'fallback')
}
