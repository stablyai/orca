export type OauthLoopbackHost = '127.0.0.1' | 'localhost' | '::1'

export type OauthLoopbackOpenArgs = {
  /** Bind interface; defaults to `127.0.0.1`. */
  host?: OauthLoopbackHost
  /** Ephemeral port when 0 or omitted; explicit loopback port (1024..65535) otherwise. */
  port?: number
  /** Exact callback pathname, e.g. `/callback`. */
  path: string
  /** Query format: `'oauth'` (default) expects `code`/`error` + `state`; `'connector'` expects `r` + `n`. */
  mode?: 'oauth' | 'connector'
  /** Expected OAuth `state` (or connector `n` nonce); omit with `requireState: true` to arm after the host answers. */
  expectedState?: string
  /** Reject hits as stray until `arm` supplies `expectedState`. */
  requireState?: boolean
  /** Max time to wait for the browser redirect (ms, clamped to 10 min). */
  timeoutMs?: number
}

export type OauthLoopbackOpened = {
  listenerId: string
  port: number
}

export type OauthLoopbackWaitResult =
  | { status: 'received'; callbackUrl: string; query: string }
  | { status: 'ended' }

export type OauthLoopbackOutcome = {
  ok: boolean
  heading?: string
  line?: string
}

/** Desktop-only local loopback catcher that relays browser OAuth callbacks to a remote host. */
export type OauthLoopbackApi = {
  open: (args: OauthLoopbackOpenArgs) => Promise<OauthLoopbackOpened | null>
  arm: (args: { listenerId: string; expectedState: string }) => Promise<boolean>
  wait: (args: { listenerId: string }) => Promise<OauthLoopbackWaitResult>
  finish: (args: { listenerId: string; outcome: OauthLoopbackOutcome }) => Promise<void>
  cancel: (args: { listenerId: string }) => Promise<void>
}
