import type { NativeChatEscapeStopBehavior } from '../input/composer/native-chat-escape-stop'
import type { NativeChatSendShortcut } from '../input/composer/native-chat-send-shortcut'
import type { NativeChatProviderChoices } from './native-chat-providers'
import type { PromptSuggestionPredictorConfig } from '../prompt-suggestions/prompt-suggestion-predictor-config'

export type NativeChatAppearanceSettings = {
  /** Absent: the system UI font while the IDE font is the default, else the IDE font. */
  fontFamily?: string
  /** Chat text size in px, 12–28; absent = 13. Explicit 14 was stored as absent before 13. */
  fontSize?: number
  /** Code text size in px, 10–24; absent = 12. */
  codeFontSize?: number
  /** Body prose line-height multiplier, 1.2–2.2; absent = 1.5 (20px at 13px). */
  lineHeight?: number
  /** Transcript and composer width; absent = comfortable (46rem). */
  width?: 'comfortable' | 'wide' | 'full'
  /** Chat contrast, 50–150; absent = 100. */
  contrast?: number
  /** Follow the terminal interface font and theme; absent = false. */
  matchTerminalInterface?: boolean
}

export type AgentDefaultSurface = 'chat' | 'terminal'

export type NativeChatGlobalSettings = {
  /** Unlisted agents follow this default; absent means terminal. */
  agentDefaultSurface?: AgentDefaultSurface
  /** A paired client saved agentDefaultSurface here, so a headless host's Terminal is a choice, not its untouched default. */
  agentDefaultSurfaceChosen?: boolean
  nativeChatAppearance?: NativeChatAppearanceSettings
  /** Off keeps chats unnamed without running a naming agent. Absent means on. */
  nativeChatAutoName?: boolean
  /** Antigravity chats name themselves with agy, on the chat's own sign-in. Absent means off. */
  antigravityChatNaming?: boolean
  /** Explicit per-agent overrides of the default surface. */
  nativeChatProviders?: NativeChatProviderChoices
  /** Own sends bring the latest into view; off keeps a reader who scrolled up in place. Absent means on. */
  nativeChatScrollToLatestOnSend?: boolean
  /** With `mod-enter` or `shift-enter`, that chord sends and Enter adds a line. Absent means `enter`. */
  nativeChatSendShortcut?: NativeChatSendShortcut
  /** What pressing Escape in the chat box does while a turn runs. Absent means `confirm`. */
  nativeChatEscapeToStop?: NativeChatEscapeStopBehavior
  /** The changed-files card under each turn that edited files. Absent means on. */
  nativeChatTurnDiffSummary?: boolean
  /** Lines saying how CI went on a pull request the chat opened or pushed to. Absent means on. */
  nativeChatCiResultLines?: boolean
  /** MCP Apps open under the tool calls that return them; off leaves each a press away. Absent means on. */
  nativeChatMcpApps?: boolean
  /** MCP servers whose apps the person hid: their calls start without the app. */
  nativeChatHiddenMcpAppServers?: string[]
  /** Bare `#123` in chat text links to the project's GitHub repo. Absent means on. */
  nativeChatLinkBareGitHubReferences?: boolean
  /** A "New" line above what arrived while the reader was away. Absent follows the default below. */
  nativeChatMarkNewMessages?: boolean
  /** Markdown styled as it is typed in the chat composer; the text sent is unchanged. Absent means on. */
  nativeChatComposerMarkdown?: boolean
  /** The agent's suggested next prompt in an empty composer. Absent means on. */
  nativeChatPromptSuggestions?: boolean
  /** Opt-in sidecar next-prompt suggestions for ACP and other agents without native predictions. Absent means off. */
  nativeChatPromptSuggestionsFallback?: boolean
  /** Which connected CLI predictor generates sidecar next-prompt suggestions (`auto` or explicit agent/model). */
  nativeChatPromptSuggestionPredictor?: PromptSuggestionPredictorConfig
  /** The computer, folder, branch and sign-in row under the composer; off for new profiles, on for older ones. */
  nativeChatComposerDetails?: boolean
  /** The chat header's Open a copy in terminal button; off for new profiles, on for older ones. */
  nativeChatContinueInTerminalButton?: boolean
  /** The `/` menu opens with the commands and skills used most, and Orca counts them. Absent means off. */
  nativeChatPickerMostUsed?: boolean
  /** How many rows that Top section shows, 1–10. Absent means 3. */
  nativeChatPickerMostUsedCount?: number
}

/** Not written into default settings, so flipping this reaches everyone who never chose. */
const NATIVE_CHAT_MARKS_NEW_MESSAGES_BY_DEFAULT = true

export function nativeChatMarksNewMessages(
  settings: { readonly nativeChatMarkNewMessages?: unknown } | null | undefined
): boolean {
  const value = settings?.nativeChatMarkNewMessages
  return typeof value === 'boolean' ? value : NATIVE_CHAT_MARKS_NEW_MESSAGES_BY_DEFAULT
}

/** Only explicit OFF keeps a reader's place on send. */
export function nativeChatScrollsToLatestOnSend(
  settings: { readonly nativeChatScrollToLatestOnSend?: unknown } | null | undefined
): boolean {
  return settings?.nativeChatScrollToLatestOnSend !== false
}

/** Only explicit OFF hides the per-turn changed-files card. */
export function nativeChatShowsTurnDiffSummary(
  settings: { readonly nativeChatTurnDiffSummary?: unknown } | null | undefined
): boolean {
  return settings?.nativeChatTurnDiffSummary !== false
}

/** Only explicit OFF hides CI result lines; the host keeps recording them either way. */
export function nativeChatShowsCiResultLines(
  settings: { readonly nativeChatCiResultLines?: unknown } | null | undefined
): boolean {
  return settings?.nativeChatCiResultLines !== false
}

/** Only explicit OFF leaves bare `#123` as text; `owner/repo#123` and URLs link either way. */
export function nativeChatLinksBareGitHubReferences(
  settings: { readonly nativeChatLinkBareGitHubReferences?: unknown } | null | undefined
): boolean {
  return settings?.nativeChatLinkBareGitHubReferences !== false
}

export const MIN_NATIVE_CHAT_PICKER_MOST_USED = 1
export const MAX_NATIVE_CHAT_PICKER_MOST_USED = 10
export const DEFAULT_NATIVE_CHAT_PICKER_MOST_USED = 3

/** Rows the `/` menu's Top section shows; 0 when it is off, whatever the saved count. */
export function nativeChatPickerTopLimit(
  settings:
    | {
        readonly nativeChatPickerMostUsed?: unknown
        readonly nativeChatPickerMostUsedCount?: unknown
      }
    | null
    | undefined
): number {
  return settings?.nativeChatPickerMostUsed === true ? nativeChatPickerMostUsedCount(settings) : 0
}

export function nativeChatPickerMostUsedCount(
  settings: { readonly nativeChatPickerMostUsedCount?: unknown } | null | undefined
): number {
  return normalizeSize(
    settings?.nativeChatPickerMostUsedCount,
    MIN_NATIVE_CHAT_PICKER_MOST_USED,
    MAX_NATIVE_CHAT_PICKER_MOST_USED,
    DEFAULT_NATIVE_CHAT_PICKER_MOST_USED
  )
}

export const MIN_NATIVE_CHAT_FONT_SIZE = 12
export const MAX_NATIVE_CHAT_FONT_SIZE = 28
export const DEFAULT_NATIVE_CHAT_FONT_SIZE = 13
export const MIN_NATIVE_CHAT_CODE_FONT_SIZE = 10
export const MAX_NATIVE_CHAT_CODE_FONT_SIZE = 24
export const DEFAULT_NATIVE_CHAT_CODE_FONT_SIZE = 12
export const DEFAULT_NATIVE_CHAT_LINE_HEIGHT = 1.5
export const MIN_NATIVE_CHAT_LINE_HEIGHT = 1.2
export const MAX_NATIVE_CHAT_LINE_HEIGHT = 2.2
export const DEFAULT_NATIVE_CHAT_CONTRAST = 100

const APPEARANCE_SETTING_KEYS = new Set([
  'fontFamily',
  'fontSize',
  'codeFontSize',
  'lineHeight',
  'width',
  'contrast',
  'matchTerminalInterface'
])

export function clampNativeChatFontSize(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_NATIVE_CHAT_FONT_SIZE
  }
  return Math.min(MAX_NATIVE_CHAT_FONT_SIZE, Math.max(MIN_NATIVE_CHAT_FONT_SIZE, Math.round(value)))
}

function normalizeSize(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.round(value)))
    : fallback
}

function normalizeLineHeight(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_NATIVE_CHAT_LINE_HEIGHT
  }
  const rounded = Math.round(value * 100) / 100
  return Math.min(MAX_NATIVE_CHAT_LINE_HEIGHT, Math.max(MIN_NATIVE_CHAT_LINE_HEIGHT, rounded))
}

export function normalizeNativeChatAppearanceSettings(
  value: unknown
): NativeChatAppearanceSettings | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  const fontFamily =
    'fontFamily' in value && typeof value.fontFamily === 'string' ? value.fontFamily.trim() : ''
  const fontSize = normalizeSize(
    'fontSize' in value ? value.fontSize : undefined,
    MIN_NATIVE_CHAT_FONT_SIZE,
    MAX_NATIVE_CHAT_FONT_SIZE,
    DEFAULT_NATIVE_CHAT_FONT_SIZE
  )
  const codeFontSize = normalizeSize(
    'codeFontSize' in value ? value.codeFontSize : undefined,
    MIN_NATIVE_CHAT_CODE_FONT_SIZE,
    MAX_NATIVE_CHAT_CODE_FONT_SIZE,
    DEFAULT_NATIVE_CHAT_CODE_FONT_SIZE
  )
  const lineHeight = normalizeLineHeight('lineHeight' in value ? value.lineHeight : undefined)
  const contrast = normalizeSize('contrast' in value ? value.contrast : undefined, 50, 150, 100)
  const matchTerminalInterface =
    'matchTerminalInterface' in value && value.matchTerminalInterface === true
  const width =
    'width' in value && (value.width === 'wide' || value.width === 'full') ? value.width : undefined
  const normalized: NativeChatAppearanceSettings = {
    ...Object.fromEntries(
      Object.entries(value).filter(([key]) => !APPEARANCE_SETTING_KEYS.has(key))
    ),
    ...(fontFamily ? { fontFamily } : {}),
    ...(fontSize !== DEFAULT_NATIVE_CHAT_FONT_SIZE ? { fontSize } : {}),
    ...(codeFontSize !== DEFAULT_NATIVE_CHAT_CODE_FONT_SIZE ? { codeFontSize } : {}),
    ...(lineHeight !== DEFAULT_NATIVE_CHAT_LINE_HEIGHT ? { lineHeight } : {}),
    ...(width ? { width } : {}),
    ...(contrast !== DEFAULT_NATIVE_CHAT_CONTRAST ? { contrast } : {}),
    ...(matchTerminalInterface ? { matchTerminalInterface } : {})
  }
  return Object.keys(normalized).length ? normalized : undefined
}

export function resolveNativeChatAppearanceSettings(
  value: unknown
): Required<NativeChatAppearanceSettings> {
  const normalized = normalizeNativeChatAppearanceSettings(value)
  return {
    fontFamily: normalized?.fontFamily ?? '',
    fontSize: normalized?.fontSize ?? DEFAULT_NATIVE_CHAT_FONT_SIZE,
    codeFontSize: normalized?.codeFontSize ?? DEFAULT_NATIVE_CHAT_CODE_FONT_SIZE,
    lineHeight: normalized?.lineHeight ?? DEFAULT_NATIVE_CHAT_LINE_HEIGHT,
    width: normalized?.width ?? 'comfortable',
    contrast: normalized?.contrast ?? DEFAULT_NATIVE_CHAT_CONTRAST,
    matchTerminalInterface: normalized?.matchTerminalInterface ?? false
  }
}

/** Effective prose, code and line-height sizes, honoring Match terminal interface. */
export function resolveNativeChatFontSizes(
  settings:
    | {
        readonly nativeChatAppearance?: NativeChatAppearanceSettings
        readonly terminalFontSize?: number
      }
    | null
    | undefined
): { fontSize: number; codeFontSize: number; lineHeightPx: number; matching: boolean } {
  const appearance = resolveNativeChatAppearanceSettings(settings?.nativeChatAppearance)
  const matching = appearance.matchTerminalInterface
  const terminalFontSize = settings?.terminalFontSize ?? 14
  const fontSize = matching ? terminalFontSize : appearance.fontSize
  const codeFontSize = matching ? terminalFontSize : appearance.codeFontSize
  return {
    fontSize,
    codeFontSize,
    lineHeightPx: Math.round((fontSize * 20) / DEFAULT_NATIVE_CHAT_FONT_SIZE),
    matching
  }
}

export function resetNativeChatAppearanceSettings(
  appearance: NativeChatAppearanceSettings | undefined
): NativeChatAppearanceSettings | undefined {
  return normalizeNativeChatAppearanceSettings(
    Object.fromEntries(
      Object.entries(appearance ?? {}).filter(([key]) => !APPEARANCE_SETTING_KEYS.has(key))
    )
  )
}

/** Only explicit OFF stops this client asking for, and showing, suggested next prompts. */
export function nativeChatShowsPromptSuggestions(
  settings: { readonly nativeChatPromptSuggestions?: unknown } | null | undefined
): boolean {
  return settings?.nativeChatPromptSuggestions !== false
}

/** Opt-in sidecar suggestions require both the master switch and explicit opt-in. */
export function nativeChatUsesSidecarPromptSuggestions(
  settings:
    | {
        readonly nativeChatPromptSuggestions?: unknown
        readonly nativeChatPromptSuggestionsFallback?: unknown
      }
    | null
    | undefined
): boolean {
  return (
    nativeChatShowsPromptSuggestions(settings) &&
    settings?.nativeChatPromptSuggestionsFallback === true
  )
}
