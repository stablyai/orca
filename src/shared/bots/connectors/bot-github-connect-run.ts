// One "Connect an account…" as the desktop and the phone show it: a code to type on GitHub, then the
// account that signed in, which the bot uses only once the person says so.
import type {
  BotGitHubConnectStart,
  BotGitHubConnectState,
  BotGitHubConnectUsed
} from './bot-github-connect'

// The host asks GitHub at GitHub's own pace; this only hears its answer.
const ASK_HOST_EVERY_MS = 1_500
// How long GitHub's codes last.
const CODE_LASTS_MS = 15 * 60_000

/** The bot's computer couldn't be asked, or its answer got lost; any other failure is its refusal. */
export class BotHostOutOfReach extends Error {
  constructor(readonly wasSent: boolean) {
    super('host_out_of_reach')
  }
}

export type BotGitHubConnectCalls = {
  start: () => Promise<BotGitHubConnectStart>
  state: (connectId: string) => Promise<BotGitHubConnectState>
  use: (connectId: string) => Promise<BotGitHubConnectUsed>
  cancel: (connectId: string) => Promise<unknown>
}

/** `unclear`: the computer didn't say why. */
type EndReason = 'expired' | 'denied' | 'failed' | 'notSaved' | 'offline' | 'unclear'

export type BotGitHubConnectView =
  | { kind: 'starting' }
  | { kind: 'code'; userCode: string }
  /** `unsent`: the yes never reached the bot's computer, and can be said again. */
  | { kind: 'signed-in'; login: string; using: boolean; unsent?: true }
  | { kind: 'connected' }
  | { kind: 'ended'; reason: EndReason }

export class BotGitHubConnectRun {
  /** Null once the person said yes: that is asked once, and closing no longer takes it back. */
  private connectId: string | null = null
  private expiresAt = 0
  /** Each start ends the one before, whose late answers then count for nothing. */
  private round = 0
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly calls: BotGitHubConnectCalls,
    private readonly show: (view: BotGitHubConnectView) => void,
    /** The host may have saved the account, also where its answer was lost or nobody looks any more. */
    private readonly mayHaveChanged: () => void
  ) {}

  /** A new code: at first, for somebody else, or after one that ended. */
  async start(): Promise<void> {
    this.stop()
    const round = this.round
    this.show({ kind: 'starting' })
    try {
      const { connectId, userCode, expiresInMs = CODE_LASTS_MS } = await this.calls.start()
      if (round !== this.round) {
        void this.calls.cancel(connectId).catch(() => undefined)
        return
      }
      this.connectId = connectId
      this.expiresAt = Date.now() + expiresInMs
      this.show({ kind: 'code', userCode })
      this.askSoon(connectId, round)
    } catch (error) {
      this.end(round, error instanceof BotHostOutOfReach ? 'offline' : 'failed')
    }
  }

  async use(login: string): Promise<void> {
    const { connectId, round } = this
    if (!connectId) {
      return
    }
    this.connectId = null
    this.show({ kind: 'signed-in', login, using: true })
    const view = await this.calls.use(connectId).then(
      ({ connected, reason = 'unclear' as const }): BotGitHubConnectView =>
        connected ? { kind: 'connected' } : { kind: 'ended', reason },
      (error: unknown) =>
        error instanceof BotHostOutOfReach && !error.wasSent
          ? { kind: 'signed-in' as const, login, using: false, unsent: true as const }
          : this.outcome(connectId, round)
    )
    if (view.kind !== 'signed-in') {
      this.mayHaveChanged()
    }
    if (round === this.round) {
      this.connectId = view.kind === 'signed-in' ? connectId : null
      this.show(view)
    }
  }

  /** Of a yes whose answer is missing: looked up, as only the person may say it again. */
  private async outcome(connectId: string, round: number): Promise<BotGitHubConnectView> {
    const until = Date.now() + CODE_LASTS_MS
    while (round === this.round && Date.now() < until) {
      const state = await this.calls
        .state(connectId)
        .catch((error: unknown) => (error instanceof BotHostOutOfReach ? null : undefined))
      if (state?.kind === 'signed-in') {
        return { ...state, using: false }
      }
      if (state?.kind === 'connected' || (state?.kind === 'ended' && state.reason === 'notSaved')) {
        return state
      }
      if (state !== null) {
        break
      }
      await new Promise((resolve) => setTimeout(resolve, ASK_HOST_EVERY_MS))
    }
    // A computer that started again, or an older one, no longer knows it.
    return { kind: 'ended', reason: 'unclear' }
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
    // A host out of reach for a moment doesn't end the code; its time does.
    const state = await this.calls
      .state(connectId)
      .catch((): BotGitHubConnectState =>
        Date.now() < this.expiresAt ? { kind: 'waiting' } : { kind: 'ended', reason: 'expired' }
      )
    if (round !== this.round) {
      return
    }
    if (state.kind === 'waiting') {
      this.askSoon(connectId, round)
    } else if (state.kind === 'ended') {
      this.end(round, state.reason)
    } else {
      this.show(state.kind === 'signed-in' ? { ...state, using: false } : state)
    }
  }

  private end(round: number, reason: EndReason): void {
    if (round === this.round) {
      this.connectId = null
      this.show({ kind: 'ended', reason })
    }
  }
}
