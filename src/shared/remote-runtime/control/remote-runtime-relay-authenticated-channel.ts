import type { PairedRuntimeConnection } from '../pairing/paired-runtime-connection'
import { parseRuntimeRelayEndpoint } from '../pairing/runtime-relay-endpoint'
import { RemoteRuntimeClientError } from '../remote-runtime-client-error'
import { errorMessage } from '../../errors/error-message'
import type { RelayClientPlatform } from '../relay/client/relay-client-platform'
import { RelayE2eeLink } from '../relay/client/relay-e2ee-link'
import {
  keepRelayResumeCredential,
  type SharedHostLinkEntry
} from '../relay/client/shared-host-relay-link'
import { RelayDialAbortedError } from '../relay/client/relay-director-fallback'
import type { resolveRelayEndpoint } from '../relay/client/relay-director-resolve'
import {
  classifyRelayChannelError,
  dialRelayRuntimeLink,
  relayCredentialUnavailableError,
  RelayRuntimeDialMemory,
  relayCredentialRefused,
  withoutRefusedDial,
  type RelayRuntimeDial
} from './remote-runtime-relay-dial-memory'
import type {
  AuthenticatedRuntimeChannelEvents,
  AuthenticatedRuntimeChannelOpener,
  ChannelClose
} from './remote-runtime-authenticated-channel'
import { relayRefusedForRoom } from './relay-host-full-backoff'
import { RelayChannelSockets } from './relay-channel-sockets'
import { createRelayCredentialCalls } from './remote-runtime-relay-credential-calls'
import { pairedRuntimeConnectionToken } from '../pairing/paired-runtime-connection'

export type RuntimeRelayCredentialStore = {
  entry: () => SharedHostLinkEntry | undefined
  noteRenewed?: (at: number) => void
  save: (entry: SharedHostLinkEntry) => void
}

/**
 * A Relay link to a paired runtime as an authenticated channel: the cell's relay-auth and hello,
 * then E2EE and token auth with the host. Like the share link, it pairs on the host's invite,
 * installs a resume credential, then resumes; the control connection above sees only the channel.
 */
export function relayRuntimeChannelOpener(
  connection: PairedRuntimeConnection,
  config: {
    platform: RelayClientPlatform
    store: RuntimeRelayCredentialStore
    clientCapabilities: readonly string[]
    randomBytes: (length: number) => Uint8Array
    newId: () => string
    /** Kept by the host's control connection across dials; a fresh one per dial otherwise. */
    memory?: RelayRuntimeDialMemory
    /** The director lookup; tests reach a stand-in. */
    resolveRelay?: typeof resolveRelayEndpoint
  }
): AuthenticatedRuntimeChannelOpener {
  return (events) => {
    const entry = config.store.entry()
    const dial = entry ? credentialToDial(entry, Date.now()) : null
    if (!entry || !dial) {
      return { ok: false, error: relayCredentialUnavailableError() }
    }
    const hostFull = config.memory?.hostFull
    if (hostFull && hostFull.remainingMs() > 0) {
      return { ok: false, error: hostFull.error() }
    }
    return {
      ok: true,
      channel: openRelayRuntimeChannel(connection, config, entry, dial, events)
    }
  }
}

function credentialToDial(entry: SharedHostLinkEntry, now: number): RelayRuntimeDial | null {
  if (entry.resume) {
    return { kind: 'resume', token: entry.resume.token, version: entry.resume.version }
  }
  if (entry.pendingResume) {
    return { kind: 'pending-resume', token: entry.pendingResume.token }
  }
  const invite = entry.offer?.relay
  return invite && invite.inviteExpiresAt > now && invite.inviteToken !== entry.refusedInvite
    ? { kind: 'invite', inviteToken: invite.inviteToken }
    : null
}

function openRelayRuntimeChannel(
  connection: PairedRuntimeConnection,
  config: Parameters<typeof relayRuntimeChannelOpener>[1],
  entry: SharedHostLinkEntry,
  dial: RelayRuntimeDial,
  events: AuthenticatedRuntimeChannelEvents
) {
  let state: 'connecting' | 'open' | 'closed' = 'connecting'
  let ready = false
  let link: RelayE2eeLink | null = null
  let cancelHold = (): void => {}
  // Settles the dial in flight: the cell admitted it (hello), or refused or dropped it first.
  let settleDial: ((result: { ok: true } | { ok: false; error: Error }) => void) | null = null
  const dialedKind = dial.kind === 'invite' ? 'invite' : 'resume'
  const memory = config.memory ?? new RelayRuntimeDialMemory()
  const calls = createRelayCredentialCalls(
    pairedRuntimeConnectionToken(connection),
    (payload) => link?.sendText(payload) ?? false
  )
  const sockets = new RelayChannelSockets(
    config.platform,
    () => state === 'closed',
    events.onReleased
  )
  const takeDial = () => {
    const settle = settleDial
    settleDial = null
    return settle
  }
  const shut = (): void => {
    state = 'closed'
    calls.failAll(new Error('relay link closed'))
    cancelHold()
    link?.close()
    takeDial()?.({ ok: false, error: new RelayDialAbortedError() })
    sockets.releaseIfClosed()
  }
  const end = (error: RemoteRuntimeClientError, close?: ChannelClose): void => {
    if (state !== 'closed') {
      shut()
      events.onClosed(error, close ? 'socket_close' : 'protocol_error', close)
    }
  }
  // A closed link's credential work must not overwrite what a newer link keeps.
  const liveStore = {
    entry: config.store.entry,
    save: (next: SharedHostLinkEntry) => {
      if (state !== 'closed') {
        config.store.save(next)
      }
    },
    randomBytes: config.randomBytes,
    newId: config.newId
  }
  // Read again for each dial: the director may have named another cell since.
  const cell = () => {
    const current = config.store.entry() ?? entry
    return current.resume?.relay ?? current.offer!.relay
  }
  const fail = (error: Error): void => {
    if (state === 'closed' || error instanceof RelayDialAbortedError) {
      return
    }
    if (relayCredentialRefused(error)) {
      const current = config.store.entry()
      const next = current ? withoutRefusedDial(current, dial) : undefined
      if (next) {
        config.store.save(next)
      }
      if (!next || !credentialToDial(next, Date.now())) {
        // Nothing left to present: say so now, so the connection stops instead of redialing.
        return end(relayCredentialUnavailableError())
      }
    }
    const { clientError, close } = classifyRelayChannelError(error)
    end(relayRefusedForRoom(error) ? memory.hostFull.error() : clientError, close)
  }
  const openLink = (relay: { cellUrl: string; relayHostId: string }) =>
    new RelayE2eeLink({
      platform: sockets.platform,
      endpoint: { cellUrl: relay.cellUrl, relayHostId: relay.relayHostId },
      ...(dial.kind === 'invite'
        ? { credential: dial.inviteToken, expectedCredentialKind: 'invite' as const }
        : { credential: dial.token, expectedCredentialKind: 'resume' as const }),
      authCredential: connection.credential,
      clientCapabilities: config.clientCapabilities,
      // Token auth over Relay carries capabilities, as a direct socket's does.
      v2TokenCapabilities: true,
      desktopPublicKeyB64: connection.hostPublicKeyB64,
      onOpen: () => {
        state = 'open'
        events.onTransportOpen()
      },
      onHello: (hello) => {
        // It let this dial in, whichever credential it took.
        memory.hostFull.clear()
        if (
          dial.kind === 'resume' &&
          (hello.credentialKind !== 'resume' || hello.acceptedCredentialVersion !== dial.version)
        ) {
          // Never dialed again: Relay holds another credential for this computer.
          const current = config.store.entry()
          if (current) {
            config.store.save(withoutRefusedDial(current, dial))
          }
          end(
            new RemoteRuntimeClientError(
              'relay_credential_mismatch',
              'Relay resumed another credential.'
            )
          )
          return
        }
        takeDial()?.({ ok: true })
        events.onAuthenticating()
      },
      onAuthenticated: () => {
        memory.noteConnected()
        events.onAnswer()
        // Invite, or an install that may have committed: install (idempotent per reqId) before
        // anything else. Resume: renew alongside.
        const mode = dial.kind === 'resume' ? 'renew' : 'install'
        const kept = keepRelayResumeCredential(calls.port, mode, liveStore, 'runtime')
        void kept.then(
          (stored) => stored && state !== 'closed' && events.onCredentialKept?.(),
          () => {}
        )
        const becomeReady = (): void => {
          if (state !== 'closed' && !ready) {
            ready = true
            events.onAuthenticated()
          }
        }
        if (mode === 'renew') {
          becomeReady()
          // Like the share link: a failed renewal is logged; the next dial confirms again.
          void kept.catch((error: unknown) => {
            if (state !== 'closed') {
              console.warn('[remote-runtime] Relay resume renewal failed', errorMessage(error))
            }
          })
          return
        }
        void kept.then(becomeReady, (error: unknown) => {
          // Admitted, yet the host can't confirm the install: drop it rather than redial it forever.
          const current = dial.kind === 'pending-resume' ? config.store.entry() : undefined
          if (current && state !== 'closed') {
            config.store.save(withoutRefusedDial(current, dial))
          }
          end(
            new RemoteRuntimeClientError(
              'relay_credential_install_failed',
              `Could not keep this server's Relay pairing: ${errorMessage(error)}`
            )
          )
        })
      },
      onText: (plaintext) => {
        events.onAnswer()
        events.onActivity?.()
        if (!calls.answer(plaintext) && ready) {
          events.onText(plaintext)
        }
      },
      onBinary: (plaintext) => {
        events.onAnswer()
        events.onActivity?.()
        if (ready) {
          events.onBinary(plaintext)
        }
      },
      onError: (error) => {
        // Each dial's own outcome: a director lookup failing after a 4404 keeps the 4404's hold.
        memory.noteDialFailed(error, dialedKind)
        const settle = takeDial()
        if (settle) {
          settle({ ok: false, error })
          return
        }
        fail(error)
      }
    })
  const dialOnce = () =>
    new Promise<{ ok: true } | { ok: false; error: Error }>((resolve) => {
      if (state === 'closed') {
        resolve({ ok: false, error: new RelayDialAbortedError() })
        return
      }
      settleDial = resolve
      // A host held offline: wait out its hold (one timer), then dial; closing cancels the wait.
      cancelHold = memory.afterHold(() => {
        if (state !== 'closed') {
          link = openLink(cell())
        }
      })
    })
  const dialed = dialRelayRuntimeLink({
    endpoint: connection.endpoint,
    resumeToken: dial.kind === 'invite' ? null : dial.token,
    memory,
    cell,
    dialOnce,
    store: config.store,
    resolveRelay: config.resolveRelay,
    beforeRedial: () => void (state = 'connecting')
  })
  void dialed.then((result) => {
    if (!result.ok) {
      fail(result.error)
    }
  })
  return {
    state: () => state,
    sendText: (plaintext: string) => ready && (link?.sendText(plaintext) ?? false),
    sendBinary: (plaintext: Uint8Array<ArrayBufferLike>) =>
      ready && (link?.sendBinary(plaintext) ?? false),
    backlogBytes: () => link?.backlogBytes() ?? 0,
    close: shut
  }
}

/** The Relay reach a test-paired runtime's endpoint names, as a link entry with its first invite. */
export function runtimeRelayLinkEntry(
  connection: PairedRuntimeConnection
): SharedHostLinkEntry | null {
  const reach = parseRuntimeRelayEndpoint(connection.endpoint)
  return reach && connection.pairedDeviceId
    ? {
        offer: {
          relay: reach,
          hostPublicKeyB64: connection.hostPublicKeyB64,
          deviceId: connection.pairedDeviceId
        }
      }
    : null
}
