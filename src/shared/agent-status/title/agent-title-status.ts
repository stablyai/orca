import { getDeepSeekBuildTitleStatus } from './providers/dsb-terminal-title'
import { qoderTitleStatus } from './providers/qoder-terminal-title'
import { mcodeTitleStatus } from './providers/mcode-terminal-title'
import { isLumoTerminalTitle, normalizeLumoTerminalTitle } from './providers/lumo-terminal-title'
import { isJcodeIdentityTerminalTitle } from './providers/jcode-terminal-title'
import { cursorTitleStatus } from './providers/cursor-terminal-title'
import {
  AGY_AGENT_NAME_RE,
  DROID_AGENT_NAME_RE,
  HERMES_AGENT_NAME_RE,
  titleHasAgentName
} from './agent-name-token-match'
import {
  CLAUDE_IDLE,
  GEMINI_IDLE,
  GEMINI_PERMISSION,
  GEMINI_WORKING,
  QUARTER_CIRCLE_SPINNER_RE,
  containsAgentSpinnerGlyph,
  containsQuarterCircleSpinner
} from './agent-title-glyphs'
import {
  CURSOR_NATIVE_TITLE_LOWER,
  STRONG_IDLE_KEYWORDS_RE,
  STRONG_PERMISSION_STATUS_SUFFIX_RE,
  STRONG_WORKING_KEYWORDS_RE,
  containsLegacyAgentName,
  isClaudeManagementTitle,
  isPiAgentTitle,
  isPiTerminalTitle,
  isGeminiTerminalTitle,
  leadingGeminiGlyphStatus,
  grokFrameTitleStatus,
  GROK_PERMISSION_TITLE,
  GROK_WORKING_TITLE,
  type AgentStatus
} from './agent-title-core'
import { isDshTerminalTitle } from './providers/dsh-terminal-title'

import { isOpenCodeNativeTitle } from './providers/opencode-terminal-title'
import {
  getPiCompatibleTitleSeparatorStatus,
  getPiCompatibleSyntheticAgentStatus
} from './providers/pi-compatible-synthetic-title'
import { getPiStateTitleStatus } from './providers/pi-state-title-marker'
import { getWrapperTitleSegments } from './terminal-title-wrapper-segments'
import { isPiMaintenance, resolveExplicitTerminalTitleAgentType } from './terminal-title-agent-type'
import { memoizeTitleClassification } from './terminal-title-classification-memo'

/** Where a working agent settled: at rest, or on a prompt that needs the user. */
export type AgentIdleStatus = Exclude<AgentStatus, 'working'>

// Maintenance can span a reconnect, or interleave with a real turn that still owns its idle edge.
function titleTurnStatus(title: string, previous: AgentStatus | null = null): AgentStatus | null {
  return isPiMaintenance(title) ? (previous ?? 'idle') : detectAgentStatusFromTitle(title)
}

/** Explicit OSC 7501 activity outranks glyphs; classify titles only without a program report. */
export function createAgentStatusTracker(
  onBecameIdle?: (
    title: string,
    meta: { status: AgentIdleStatus; staleWorkingTitleClear?: true }
  ) => void,
  onBecameWorking?: () => void,
  onAgentExited?: () => void,
  initialTitle?: string
): {
  /** `staleWorkingTitleClear`: the title came from the stale-working timer, so its idle edge is not a completion. */
  handleTitle: (title: string, staleWorkingTitleClear?: true) => void
  handleProgramActivity: (activity: AgentStatus | null) => void
  /** Adopt replayed activity without edges, as replayed titles move no status. */
  seedProgramActivity: (activity: AgentStatus | null) => void
  seedTitle: (title: string) => void
  restoreLastExit: (confirmedStatus?: AgentStatus) => AgentStatus | null
  /** The agent's end was proven elsewhere: no status stands, and no edge fires. */
  forgetStatus: () => void
  reset: () => void
} {
  // Restore a silent baseline so hidden agents can still emit their later idle transition.
  let lastStatus: AgentStatus | null = initialTitle ? titleTurnStatus(initialTitle) : null
  let restorableExitStatus: AgentStatus | null = null
  let programActivity: AgentStatus | null = null
  let lastTitle = initialTitle ?? ''

  function transition(newStatus: AgentStatus | null, title: string, staleClear?: true): void {
    if (newStatus !== null) {
      restorableExitStatus = null
    }
    if (lastStatus === 'working' && newStatus !== null && newStatus !== 'working') {
      onBecameIdle?.(
        title,
        staleClear ? { status: newStatus, staleWorkingTitleClear: true } : { status: newStatus }
      )
    }
    if (lastStatus !== 'working' && newStatus === 'working') {
      onBecameWorking?.()
    }
    // A shell title after idle/permission proves exit; during work it may be transient.
    if (lastStatus !== null && lastStatus !== 'working' && newStatus === null) {
      restorableExitStatus = lastStatus
      lastStatus = null
      onAgentExited?.()
    }
    if (newStatus !== null) {
      lastStatus = newStatus
    }
  }

  return {
    handleTitle(title: string, staleClear?: true): void {
      lastTitle = title
      transition(programActivity ?? titleTurnStatus(title, lastStatus), title, staleClear)
    },
    handleProgramActivity(activity: AgentStatus | null): void {
      programActivity = activity
      // Why no transition on null: the program stopped reporting, so the next title decides.
      if (activity !== null) {
        transition(activity, lastTitle)
      }
    },
    seedProgramActivity(activity: AgentStatus | null): void {
      programActivity = activity
      // The restored state is the baseline later live edges compare against.
      if (activity !== null) {
        lastStatus = activity
        restorableExitStatus = null
      }
    },
    seedTitle(title: string): void {
      lastTitle = title
      lastStatus = programActivity ?? titleTurnStatus(title)
      restorableExitStatus = null
    },
    restoreLastExit(confirmedStatus?: AgentStatus): AgentStatus | null {
      const restoredStatus = confirmedStatus ?? (lastStatus === null ? restorableExitStatus : null)
      if (restoredStatus !== null) {
        lastStatus = restoredStatus
      }
      restorableExitStatus = null
      return restoredStatus
    },
    forgetStatus(): void {
      lastStatus = null
      restorableExitStatus = null
    },
    reset(): void {
      lastStatus = null
      restorableExitStatus = null
      programActivity = null
      lastTitle = ''
    }
  }
}

/**
 * Normalize high-churn agent titles into stable display labels before storage.
 */
export function normalizeTerminalTitle(title: string): string {
  const proposal = proposeTerminalTitle(title)
  return proposal === title ||
    resolveExplicitTerminalTitleAgentType(title) === resolveExplicitTerminalTitleAgentType(proposal)
    ? proposal
    : title
}

const GEMINI_DISPLAY_LABEL = 'Gemini CLI'
const QODER_DISPLAY_LABEL = 'Qoder CLI'
const QODER_CN_DISPLAY_LABEL = 'Qoder CLI CN'
const QODER_TITLE_GLYPHS = { working: GEMINI_WORKING, permission: '▲', idle: GEMINI_IDLE } as const
const DESTRUCTIVE_TITLE_STAMPS: ReadonlySet<string> = new Set([
  ...[GEMINI_WORKING, GEMINI_PERMISSION, GEMINI_IDLE].map(
    (glyph) => `${glyph} ${GEMINI_DISPLAY_LABEL}`
  ),
  ...Object.values(QODER_TITLE_GLYPHS).flatMap((glyph) =>
    [QODER_DISPLAY_LABEL, QODER_CN_DISPLAY_LABEL].map((label) => `${glyph} ${label}`)
  ),
  GROK_WORKING_TITLE,
  GROK_PERMISSION_TITLE
])

export function isNormalizedAgentTitleStamp(title: string): boolean {
  return DESTRUCTIVE_TITLE_STAMPS.has(title)
}

function proposeTerminalTitle(title: string): string {
  const lumoTitle = normalizeLumoTerminalTitle(title)
  if (lumoTitle || !title || getDeepSeekBuildTitleStatus(title)) {
    return lumoTitle ?? title
  }
  const qoderStatus = qoderTitleStatus(title)
  if (qoderStatus) {
    const label = title.includes(QODER_CN_DISPLAY_LABEL)
      ? QODER_CN_DISPLAY_LABEL
      : QODER_DISPLAY_LABEL
    return `${QODER_TITLE_GLYPHS[qoderStatus]} ${label}`
  }

  // Pi/OMP explicit markers outrank Gemini glyphs embedded in free-form session/cwd labels.
  if (!getPiStateTitleStatus(title) && isGeminiTerminalTitle(title)) {
    const status = detectAgentStatusFromTitle(title)
    if (status === 'permission') {
      return `${GEMINI_PERMISSION} ${GEMINI_DISPLAY_LABEL}`
    }
    if (status === 'working') {
      return `${GEMINI_WORKING} ${GEMINI_DISPLAY_LABEL}`
    }
    // Require a leading idle glyph before stamping Gemini rest state; a buried glyph is not readiness evidence.
    if (status === 'idle' && leadingGeminiGlyphStatus(title) === 'idle') {
      return `${GEMINI_IDLE} ${GEMINI_DISPLAY_LABEL}`
    }
  }

  // Canonicalize Pi/OMP braille frames in place, including medial frames and multiplexer segments, retaining session/cwd (#16093, #8032).
  if (getWrapperTitleSegments(title).some(isPiAgentTitle)) {
    return canonicalizeBrailleSpinnerFrame(title)
  }

  // Collapse Grok spinner/activity/blink churn to one label per state; idle titles pass through so the final semantic title remains (#7863).
  const grokStatus = grokFrameTitleStatus(title)
  if (grokStatus) {
    return grokStatus === 'permission' ? GROK_PERMISSION_TITLE : GROK_WORKING_TITLE
  }

  return title
}

/** Why: any braille frame reads as the same animation step, so consecutive frames dedupe. */
function canonicalizeBrailleSpinnerFrame(title: string): string {
  let canonical = ''
  for (const char of title) {
    const codePoint = char.codePointAt(0)
    canonical +=
      codePoint !== undefined && codePoint >= 0x2800 && codePoint <= 0x28ff ? '\u280b' : char
  }
  return canonical
}

// agy titles carry its conversation summary and its waits arrive only through hooks.
function hasPermissionTitleSegment(title: string): boolean {
  return getWrapperTitleSegments(title).some(
    (segment) =>
      !AGY_AGENT_NAME_RE.test(segment) &&
      !titleHasAgentName(segment, 'antigravity') &&
      (containsLegacyAgentName(segment) ||
        DROID_AGENT_NAME_RE.test(segment) ||
        HERMES_AGENT_NAME_RE.test(segment)) &&
      STRONG_PERMISSION_STATUS_SUFFIX_RE.test(segment)
  )
}

function computeAgentStatusFromTitle(title: string): AgentStatus | null {
  if (!title || isLumoTerminalTitle(title)) {
    return null
  }
  const providerStatus =
    getDeepSeekBuildTitleStatus(title) ??
    qoderTitleStatus(title) ??
    cursorTitleStatus(title) ??
    mcodeTitleStatus(title) ??
    grokFrameTitleStatus(title)
  if (providerStatus) {
    return providerStatus
  }
  if (isClaudeManagementTitle(title) || title.trim().toLowerCase() === CURSOR_NATIVE_TITLE_LOWER) {
    return null
  }

  if (isOpenCodeNativeTitle(title)) {
    return containsAgentSpinnerGlyph(title) ? 'working' : 'idle'
  }

  // Pi/OMP explicit markers outrank glyphs/keywords embedded in free-form cwd/session labels.
  const piStateStatus = getPiStateTitleStatus(title)
  if (piStateStatus) {
    return piStateStatus
  }

  // DSH uses Gemini's ✦ working glyph at rest; ignore it here. DSH braille covers active spinners and hooks remain authoritative.
  if (!isDshTerminalTitle(title)) {
    const geminiGlyphStatus = leadingGeminiGlyphStatus(title)
    if (geminiGlyphStatus) {
      return geminiGlyphStatus
    }
  }

  // Resolve synthetic Pi/OMP idle/permission labels before generic Pi/braille checks.
  const piCompatibleSyntheticAgentStatus = getPiCompatibleSyntheticAgentStatus(title)
  if (piCompatibleSyntheticAgentStatus) {
    return piCompatibleSyntheticAgentStatus
  }

  if (title.startsWith(`${CLAUDE_IDLE} `) || title === CLAUDE_IDLE) {
    return 'idle'
  }
  // Activity comes from jcodePaneTitleStatus; the identity alone says Jcode is at rest.
  if (isJcodeIdentityTerminalTitle(title)) {
    return 'idle'
  }
  // Read π ! as blocked before generic idle or OMP user waits disappear.
  const piCompatibleSeparatorStatus = getPiCompatibleTitleSeparatorStatus(title)
  if (piCompatibleSeparatorStatus) {
    return piCompatibleSeparatorStatus
  }
  if (isPiTerminalTitle(title)) {
    return 'idle'
  }
  if (containsAgentSpinnerGlyph(title)) {
    return 'working'
  }
  const hasDroidAgentName = DROID_AGENT_NAME_RE.test(title)
  const hasHermesAgentName = HERMES_AGENT_NAME_RE.test(title)
  const hasAgyAgentName = AGY_AGENT_NAME_RE.test(title)
  const hasLegacyAgentName = containsLegacyAgentName(title)
  if (!hasLegacyAgentName && !hasDroidAgentName && !hasHermesAgentName && !hasAgyAgentName) {
    return null
  }
  if (hasPermissionTitleSegment(title)) {
    return 'permission'
  }
  // Why: boundary-aware regexes avoid cwd/path and substring false positives.
  if (STRONG_IDLE_KEYWORDS_RE.test(title)) {
    return 'idle'
  }
  if (STRONG_WORKING_KEYWORDS_RE.test(title)) {
    return 'working'
  }
  if (title.startsWith('. ')) {
    return 'working'
  }
  if (title.startsWith('* ')) {
    return 'idle'
  }

  // Droid hooks own completion; name-only titles cannot end a still-sleeping execute tool.
  if (hasDroidAgentName && !hasLegacyAgentName) {
    return null
  }

  return 'idle'
}

/** Memoize by unchanged title so sidebar/tab selector reads skip repeated parsing. */
export const detectAgentStatusFromTitle: (title: string) => AgentStatus | null =
  memoizeTitleClassification(computeAgentStatusFromTitle)

/** Quarter-circle-only titles prove activity, not ownership; pane writers need independent evidence (STA-4028, #13925). */
export function isQuarterCircleSpinnerOnlyAgentTitle(title: string | null | undefined): boolean {
  if (!title || !containsQuarterCircleSpinner(title)) {
    return false
  }
  return detectAgentStatusFromTitle(title.replace(QUARTER_CIRCLE_SPINNER_RE, '').trim()) === null
}
