import type { GlobalSettings } from './global-settings-types'
import { DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES } from '../native-chat/settings/native-chat-idle-stop'
import {
  DEFAULT_USAGE_LIMIT_WARNING_ACTION,
  USAGE_LIMIT_WARNING_OFF
} from '../native-chat/settings/native-chat-usage-limit-warning'

/** Built per call so no profile shares the array and object values. */
export function getDefaultNativeChatSettings() {
  return {
    nativeChatResumeWorkOnRestart: true,
    nativeChatAutoContinueAfterUsageLimit: true,
    nativeChatAutoContinueAfterUsageLimitDefaultedOn: true,
    nativeChatUsageLimitWarningPercent: USAGE_LIMIT_WARNING_OFF,
    nativeChatUsageLimitWarningAction: DEFAULT_USAGE_LIMIT_WARNING_ACTION,
    nativeChatIdleStopMinutes: DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES,
    nativeChatIdleCompaction: true,
    nativeChatBackgroundCompaction: false,
    nativeChatClaudeArtifactTool: false,
    nativeChatPromptSuggestionsFallback: false,
    nativeChatPromptSuggestionPredictor: { mode: 'auto' as const },
    nativeChatInlineVisuals: true,
    nativeChatLinkPreviews: true,
    nativeChatOpenedPullRequests: true,
    nativeChatScrollToLatestOnSend: true,
    nativeChatTurnDiffSummary: true,
    nativeChatInheritShellEnvironment: true,
    nativeChatShellEnvironmentVariables: [],
    nativeChatSessionOptions: {},
    // New chats of agents on their own settings; others start in their agent permission.
    nativeChatPermissionMode: 'full-access'
  } satisfies Partial<GlobalSettings>
}
