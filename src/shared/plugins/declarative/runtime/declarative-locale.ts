import { hostAtom, read, type OrcaAtom } from './declarative-atoms'
import { readHostMessage } from './declarative-host-messages'
import type { OrcaBridge, OrcaDisposable } from './declarative-runtime-types'

export type DeclarativeLocale = {
  atom: OrcaAtom<string>
  subscription: OrcaDisposable | null
}

/** The reactive UI locale of a declarative panel, updated from the frame's locale event. */
export function createDeclarativeLocale(bridge: OrcaBridge | null): DeclarativeLocale {
  const locale = hostAtom<string>(bridge?.locale ?? 'en')
  const subscription =
    bridge?.on?.('locale', (payload) => {
      const next = readHostMessage(payload).locale
      if (typeof next === 'string' && next !== '' && read(locale.atom) !== next) {
        locale.set(next.slice(0, 64))
      }
    }) ?? null
  return { atom: locale.atom, subscription }
}
