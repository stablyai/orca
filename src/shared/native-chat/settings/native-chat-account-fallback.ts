export type NativeChatAccountFallback = {
  codex: string[]
  claude: string[]
  antigravity?: string[]
  checkIntervalMinutes: number
}

export const DEFAULT_NATIVE_CHAT_ACCOUNT_FALLBACK: NativeChatAccountFallback = {
  codex: [],
  claude: [],
  checkIntervalMinutes: 1
}

export type NativeChatAccountFallbackSettings = {
  nativeChatUsageLimitAccountFallback?: NativeChatAccountFallback
}
