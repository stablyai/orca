// One "Connect an account…" as the desktop and the phone show it: a code to type on GitHub, then the
// account that signed in, which the bot uses only once the person says so.
import type { BotGitHubConnectStart, BotGitHubConnectState } from './bot-github-connect'

// The host asks GitHub at GitHub's own pace; this only hears its answer.
const ASK_HOST_EVERY_MS = 1_500

export type BotGitHubConnectCalls = {
  start: () => Promise<BotGitHubConnectStart>
  state: (connectId: string) => Promise<BotGitHubConnectState>
  use: (connectId: string) => Promise<{ connected: boolean }>
  cancel: (connectId: string) => Promise<unknown>
}

export type BotGitHubConnectView =
  | { kind: 'starting' }
  | { kind: 'code'; userCode: string; page: string }
  | { kind: 'signed-in'; login: string; using: boolean }
  | { kind: 'connected' }
  | { kind: 'ended'; reason: 'expired' | 'denied' | 'failed' }

export class BotGitHubConnectRun {
  private connectId: string | null = null
  /** Each start ends the one before, whose late answers then count for nothing. */
  private round = 0
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly calls: BotGitHubConnectCalls,
    private readonly show: (view: BotGitHubConnectView) => void
  ) {}

  /** A new code: at first, for somebody else, or after one that ended. */
  async start(): Promise<void> {
    this.stop()
    const round = this.round
    this.show({ kind: 'starting' })
    try {
      const { connectId, userCode, page } = await this.calls.start()
      if (round !== this.round) {
        void this.calls.cancel(connectId).catch(() => undefined)
        return
      }
      this.connectId = connectId
      this.show({ kind: 'code', userCode, page })
      this.askSoon(connectId, round)
    } catch {
      this.end(round, 'failed')
    }
  }

  async use(login: string): Promise<void> {
    const { connectId, round } = this
    if (!connectId) {
      return
    }
    this.show({ kind: 'signed-in', login, using: true })
    const connected = await this.calls.use(connectId).then(
      (answer) => answer.connected,
      () => false
    )
    if (round !== this.round) {
      return
    }
    this.connectId = null
    this.show(connected ? { kind: 'connected' } : { kind: 'ended', reason: 'failed' })
  }

  /** Closed or started again: a code nobody confirmed connects nothing. */
  stop(): void {
    this.round++
    clearTimeout(this.timer)
    const connectId = this.connectId
    this.connectId = null
    if (connectId) {
      void this.calls.cancel(connectId).catch(() => undefined)
    }
  }

  private askSoon(connectId: string, round: number): void {
    this.timer = setTimeout(() => void this.ask(connectId, round), ASK_HOST_EVERY_MS)
  }

  private async ask(connectId: string, round: number): Promise<void> {
    // A host out of reach for a moment doesn't end the code.
    const state = await this.calls.state(connectId).catch(() => ({ kind: 'waiting' }) as const)
    if (round !== this.round) {
      return
    }
    if (state.kind === 'waiting') {
      this.askSoon(connectId, round)
    } else if (state.kind === 'signed-in') {
      this.show({ ...state, using: false })
    } else {
      this.end(round, state.reason)
    }
  }

  private end(round: number, reason: 'expired' | 'denied' | 'failed'): void {
    if (round === this.round) {
      this.connectId = null
      this.show({ kind: 'ended', reason })
    }
  }
}
