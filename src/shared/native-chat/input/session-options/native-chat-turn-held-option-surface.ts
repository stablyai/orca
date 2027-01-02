import type { SessionOptionDescriptor } from '../native-chat-session-options'
import { setBoundedScopeCacheEntry } from '../composer/native-chat-scope-cache'
import type { NativeChatPtySessionOptionsSurface } from './native-chat-pty-session-options'
import { NativeChatHeldPickDeferredError } from './native-chat-session-option-dispatch'
import {
  markNativeChatTurnOptionPicks,
  NO_NATIVE_CHAT_TURN_OPTION_PICKS,
  takesNativeChatTurnOptionPick,
  withNativeChatTurnOptionPick,
  type NativeChatTurnOptionPicks
} from './native-chat-turn-option-picks'

// Long enough for the agent to report the turn a queued message started.
const DEFERRED_PICK_RETRY_MS = 5_000

// Per chat, so a surface rebuilt mid-turn keeps the picks; leaving the chat drops them.
const heldPicksByScope = new Map<string, NativeChatTurnOptionPicks>()
// Counts drops per chat, so a surface still showing or sending dropped picks lets them go.
const dropsByScope = new Map<string, number>()

/** Per chat, so a surface rebuilt while held picks are typed still sees them and waits. */
type ScopeTurn = {
  working: boolean
  sending: NativeChatTurnOptionPicks
  /** The chat's shown surfaces, by republish; each republishes when a pick settles. */
  shown: Map<() => void, NativeChatPtySessionOptionsSurface>
}
const turnsByScope = new Map<string, ScopeTurn>()

function scopeTurn(scopeKey: string, working: boolean): ScopeTurn {
  const existing = turnsByScope.get(scopeKey)
  if (existing) {
    return existing
  }
  const turn: ScopeTurn = {
    working,
    sending: NO_NATIVE_CHAT_TURN_OPTION_PICKS,
    shown: new Map()
  }
  setBoundedScopeCacheEntry(turnsByScope, scopeKey, turn)
  return turn
}

export function dropNativeChatTurnHeldOptionPicks(scopeKey: string): void {
  heldPicksByScope.delete(scopeKey)
  turnsByScope.delete(scopeKey)
  setBoundedScopeCacheEntry(dropsByScope, scopeKey, (dropsByScope.get(scopeKey) ?? 0) + 1)
}

export type NativeChatTurnHeldOptionSurface = NativeChatPtySessionOptionsSurface & {
  /** Idle sends the held picks once, model first, through the surface's own commands. */
  setWorking(working: boolean): void
  /** The held pick being typed after the turn; its command waits for queued messages. */
  sendingHeldPick(): string | null
}

function withoutMidTurnActions(snapshot: SessionOptionDescriptor[]): SessionOptionDescriptor[] {
  return snapshot.map((descriptor) =>
    descriptor.action && descriptor.settable ? { ...descriptor, settable: false } : descriptor
  )
}

function modelFirst(picks: NativeChatTurnOptionPicks): string[] {
  return [...picks.keys()].sort(
    (left, right) => Number(right === 'model') - Number(left === 'model')
  )
}

/** A terminal agent reads typed option commands as input, so picks made mid-turn wait for the turn to end. */
export function holdNativeChatOptionPicksDuringTurns(args: {
  surface: NativeChatPtySessionOptionsSurface
  scopeKey: string
  onHeldPickFailed?: (error: unknown) => void
}): NativeChatTurnHeldOptionSurface {
  const { surface: inner, scopeKey } = args
  // The turn state this surface was last told, so a record taken after a drop still holds picks mid-turn.
  let working = false
  let turn = scopeTurn(scopeKey, working)
  const listeners = new Set<(snapshot: SessionOptionDescriptor[]) => void>()
  const held = (): NativeChatTurnOptionPicks =>
    heldPicksByScope.get(scopeKey) ?? NO_NATIVE_CHAT_TURN_OPTION_PICKS
  const setHeld = (picks: NativeChatTurnOptionPicks): void => {
    if (picks.size === 0) {
      heldPicksByScope.delete(scopeKey)
    } else {
      setBoundedScopeCacheEntry(heldPicksByScope, scopeKey, picks)
    }
  }
  const build = (): SessionOptionDescriptor[] => {
    const shown = markNativeChatTurnOptionPicks(
      markNativeChatTurnOptionPicks(inner.getSnapshot(), turn.sending, 'sending'),
      held(),
      'held'
    )
    return turn.working ? withoutMidTurnActions(shown) : shown
  }
  let snapshot = build()
  const drops = (): number => dropsByScope.get(scopeKey) ?? 0
  let seenDrops = drops()
  // True once when the chat was left since last seen; its sending picks go with it. Safe in render: it
  // only rebuilds the snapshot, which getSnapshot hands out.
  const tookDrop = (): boolean => {
    if (drops() === seenDrops) {
      return false
    }
    seenDrops = drops()
    turn = scopeTurn(scopeKey, working)
    snapshot = build()
    return true
  }
  const publish = (): SessionOptionDescriptor[] => {
    snapshot = build()
    for (const listener of listeners) {
      listener(snapshot)
    }
    return snapshot
  }
  inner.subscribe(publish)
  const publishShown = (): void => {
    publish()
    for (const republish of turn.shown.keys()) {
      if (republish !== publish) {
        republish()
      }
    }
  }
  // Each surface holds its own copy of the chat's record, so the others adopt what this one set.
  const shareSettled = (settled: SessionOptionDescriptor): void => {
    const { id } = settled
    const value = settled.kind.currentValue
    if (value === undefined) {
      return
    }
    // A sent but unread value stays unconfirmed on the other surfaces too.
    const unconfirmed = settled.valueSource === 'dispatched' ? [id] : undefined
    for (const [republish, other] of turn.shown) {
      if (republish !== publish) {
        other.reportSessionOptions({ [id]: value }, undefined, unconfirmed)
      }
    }
  }

  const settleSending = (id: string): void => {
    const next = new Map(turn.sending)
    next.delete(id)
    turn.sending = next
  }
  /** A turn started before these were typed: hold them again unless a newer pick replaced them. */
  const holdAgain = (ids: readonly string[], picks: NativeChatTurnOptionPicks): void => {
    const again = new Map(held())
    for (const id of ids) {
      const pick = picks.get(id)
      if (pick && turn.sending.get(id) === pick) {
        settleSending(id)
        if (!again.has(id)) {
          again.set(id, pick)
        }
      }
    }
    setHeld(again)
  }
  const sendHeld = async (picks: NativeChatTurnOptionPicks): Promise<void> => {
    const ids = modelFirst(picks)
    for (const [index, id] of ids.entries()) {
      if (tookDrop()) {
        publishShown()
        return
      }
      if (turn.working) {
        holdAgain(ids.slice(index), picks)
        publishShown()
        return
      }
      const pick = picks.get(id)
      // A direct pick after the turn already replaced this one.
      if (!pick || turn.sending.get(id) !== pick) {
        continue
      }
      try {
        const settled = await inner.setOption(id, pick.value)
        // A superseded or refused write settles on another value; share that one.
        const descriptor = settled.refused
          ? undefined
          : settled.snapshot.find((row) => row.id === id)
        if (descriptor) {
          shareSettled(descriptor)
        }
      } catch (error) {
        // A chat left while the write waited takes its picks with it.
        if (tookDrop()) {
          publishShown()
          return
        }
        if (error instanceof NativeChatHeldPickDeferredError) {
          holdAgain(ids.slice(index), picks)
          publishShown()
          retryUnlessTurnStarts()
          return
        }
        args.onHeldPickFailed?.(error)
        // The other picks were made for the new model; on the old one they would change the wrong settings.
        if (id === 'model') {
          for (const rest of ids.slice(index)) {
            if (turn.sending.get(rest) === picks.get(rest)) {
              settleSending(rest)
            }
          }
          publishShown()
          return
        }
      } finally {
        if (turn.sending.get(id) === pick) {
          settleSending(id)
          publishShown()
        }
      }
    }
  }

  const sendHeldNow = (picks: NativeChatTurnOptionPicks): void => {
    setHeld(NO_NATIVE_CHAT_TURN_OPTION_PICKS)
    turn.sending = new Map([...turn.sending, ...picks])
    void sendHeld(picks)
  }
  // A queued message that went first may not start a turn after all (it failed, or was refused);
  // then no turn end comes to send the picks it deferred, so they go once it is clear none began.
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  const retryUnlessTurnStarts = (): void => {
    if (retryTimer) {
      clearTimeout(retryTimer)
    }
    retryTimer = setTimeout(() => {
      retryTimer = null
      const picks = held()
      if (!tookDrop() && !turn.working && picks.size > 0) {
        sendHeldNow(picks)
        publishShown()
      }
    }, DEFERRED_PICK_RETRY_MS)
  }

  return {
    ...inner,
    getSnapshot: () => {
      tookDrop()
      return snapshot
    },
    subscribe: (listener) => {
      listeners.add(listener)
      turn.shown.set(publish, inner)
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          turn.shown.delete(publish)
        }
      }
    },
    setOption: (id, value) => {
      tookDrop()
      const descriptor = inner.getSnapshot().find((row) => row.id === id)
      if (!turn.working || !takesNativeChatTurnOptionPick(descriptor)) {
        if (held().has(id) || turn.sending.has(id)) {
          setHeld(new Map([...held()].filter(([heldId]) => heldId !== id)))
          settleSending(id)
          publish()
        }
        return inner.setOption(id, value)
      }
      // Compared with the running value now, which a report may have changed since the first pick.
      const others = new Map([...held()].filter(([heldId]) => heldId !== id))
      setHeld(withNativeChatTurnOptionPick(others, descriptor, value))
      return Promise.resolve({ snapshot: publish() })
    },
    sendingHeldPick: () => {
      tookDrop()
      return turn.sending.keys().next().value ?? null
    },
    setWorking: (next) => {
      working = next
      const dropped = tookDrop()
      const picks = held()
      if (next === turn.working && (next || picks.size === 0)) {
        if (dropped) {
          publish()
        }
        return
      }
      turn.working = next
      if (!next && picks.size > 0) {
        sendHeldNow(picks)
      }
      publish()
    }
  }
}
