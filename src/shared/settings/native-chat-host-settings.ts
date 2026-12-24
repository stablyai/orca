import * as z from 'zod'
import { DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES } from '../native-chat/settings/native-chat-idle-stop'
import * as promptSuggestionsHost from '../native-chat/prompt-suggestions/prompt-suggestion-predictor-schema'

// A function, so no schema is built at load outside the settings object that uses them.
export const nativeChatHostSettingSchema = () => ({
  nativeChatAutoName: z.boolean(),
  antigravityChatNaming: z.boolean(),
  nativeChatAutoContinueAfterUsageLimit: z.boolean(),
  nativeChatIdleStopMinutes: z.number().min(0),
  nativeChatIdleCompaction: z.boolean(),
  nativeChatBackgroundCompaction: z.boolean(),
  nativeChatClaudeArtifactTool: z.boolean(),
  nativeChatGentleSteer: z.boolean(),
  ...promptSuggestionsHost.PROMPT_SUGGESTIONS_HOST_SETTING_SCHEMA,
  nativeChatInheritShellEnvironment: z.boolean(),
  // Names are filtered when a chat starts (normalizeNativeChatShellEnvironmentVariables).
  nativeChatShellEnvironmentVariables: z.array(z.string())
})

export const NATIVE_CHAT_HOST_SETTING_FALLBACKS = {
  nativeChatAutoName: true,
  antigravityChatNaming: false,
  nativeChatAutoContinueAfterUsageLimit: true,
  nativeChatIdleStopMinutes: DEFAULT_NATIVE_CHAT_IDLE_STOP_MINUTES,
  nativeChatIdleCompaction: true,
  nativeChatBackgroundCompaction: false,
  nativeChatClaudeArtifactTool: false,
  nativeChatGentleSteer: false,
  ...promptSuggestionsHost.PROMPT_SUGGESTIONS_HOST_SETTING_FALLBACKS,
  nativeChatInheritShellEnvironment: true,
  nativeChatShellEnvironmentVariables: []
}
