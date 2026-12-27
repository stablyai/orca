import { RemoteRuntimeClientError } from '../remote-runtime-client-error'

/**
 * Who a relayed refusal is worded for: a paired phone, or a paired desktop/web client (another
 * computer, for which "your computer" would name itself, not the desktop the host runs on).
 */
export type RelayedClientAudience = 'phone' | 'computer'

/**
 * A refusal that can be worded again for another audience. One shared read (a grant sync) may be
 * refused in the wording of whoever's read it was; each client's open rewords it for that client.
 */
export class RelayedClientRefusal extends RemoteRuntimeClientError {
  constructor(
    code: string,
    private readonly wordFor: (audience: RelayedClientAudience) => string,
    readonly audience: RelayedClientAudience = 'phone'
  ) {
    super(code, wordFor(audience))
  }

  /** This refusal as `audience` reads it. */
  wordedFor(audience: RelayedClientAudience): RelayedClientRefusal {
    return audience === this.audience
      ? this
      : new RelayedClientRefusal(this.code, this.wordFor, audience)
  }
}
