import type { GlobalSettings } from './global-settings-types'
import { DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES } from '../native-chat/settings/native-chat-idle-stop'

// Split out of buildDefaultSettings (default-global-settings.ts) to keep that file under the line ratchet.
export const DEFAULT_NATIVE_CHAT_SETTINGS = {
  nativeChatResumeWorkOnRestart: true,
  nativeChatAutoContinueAfterUsageLimit: true,
  nativeChatAutoContinueAfterUsageLimitDefaultedOn: true,
  nativeChatIdleStopMinutes: DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES,
  nativeChatIdleCompaction: true,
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
