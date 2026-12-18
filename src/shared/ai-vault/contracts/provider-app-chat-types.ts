/** One chat as the Claude or Codex app's own sidebar lists it: no scheduled, headless or archived runs. */
export type ProviderAppChat = {
  agent: 'claude' | 'codex'
  /** Transcript id, as AiVaultSession.sessionId has it. */
  sessionId: string
  /** The app's own id for the chat; children name their parent by it. */
  appChatId: string
  parentAppChatId: string | null
  title: string
  /** The project folder the app files the chat under, even when it ran in a worktree of it. */
  folder: string
  updatedAt: number
  pinned: boolean
}

export type ProviderAppChatList = {
  chats: ProviderAppChat[]
}
