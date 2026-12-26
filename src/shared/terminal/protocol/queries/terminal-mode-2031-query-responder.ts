type Disposable = { dispose: () => void }

type EscapeSequenceId = { prefix?: string; intermediates?: string; final: string }

type Mode2031Parser = {
  registerCsiHandler: (
    id: EscapeSequenceId,
    callback: (params: (number | number[])[]) => boolean
  ) => Disposable
  registerEscHandler: (id: EscapeSequenceId, callback: () => boolean) => Disposable
}

export type Mode2031QueryResponder = Disposable & {
  /** Adopt a subscription change whose bytes never reached this parser. */
  setSubscribed: (subscribed: boolean) => void
}

/** Answers `CSI ?2031$p`, which xterm reports as unknown; tracks the mode while parsing because one chunk can subscribe and then ask. */
export function installMode2031QueryResponder(deps: {
  parser: Mode2031Parser
  /** Must already be gated to the reply owner for the chunk being parsed. */
  emitReply: (reply: string) => void
  /** True while restored bytes are parsed: they neither ask nor subscribe. */
  isReplaying?: () => boolean
}): Mode2031QueryResponder {
  let subscribed = false
  const trackMode =
    (enabled: boolean) =>
    (params: (number | number[])[]): boolean => {
      if (params.includes(2031) && !deps.isReplaying?.()) {
        subscribed = enabled
      }
      return false
    }
  const trackReset = (): boolean => {
    if (!deps.isReplaying?.()) {
      subscribed = false
    }
    return false
  }
  const disposables = [
    deps.parser.registerCsiHandler({ prefix: '?', final: 'h' }, trackMode(true)),
    deps.parser.registerCsiHandler({ prefix: '?', final: 'l' }, trackMode(false)),
    deps.parser.registerCsiHandler({ intermediates: '!', final: 'p' }, trackReset),
    deps.parser.registerEscHandler({ final: 'c' }, trackReset),
    deps.parser.registerCsiHandler({ prefix: '?', intermediates: '$', final: 'p' }, (params) => {
      if (params[0] !== 2031) {
        return false
      }
      if (!deps.isReplaying?.()) {
        deps.emitReply(`\x1b[?2031;${subscribed ? 1 : 2}$y`)
      }
      return true
    })
  ]
  return {
    setSubscribed: (next) => {
      subscribed = next
    },
    dispose: () => disposables.forEach((disposable) => disposable.dispose())
  }
}
