/** A code the person types at GitHub's `page`, in any browser, to connect an account to a bot. */
export type BotGitHubConnectStart = {
  connectId: string
  userCode: string
  page: string
  intervalMs: number
  expiresAt: number
}

/** `signed-in`: nothing is connected until the person says yes to that account. */
export type BotGitHubConnectState =
  | { kind: 'waiting' }
  | { kind: 'signed-in'; login: string }
  | { kind: 'ended'; reason: 'expired' | 'denied' | 'failed' }
