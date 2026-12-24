import { sliceAtCodeUnitLimit } from '../../../text/surrogate-safe-text-slice'
import { hostAtom, read, type OrcaAtom } from './declarative-atoms'
import { describePluginError } from './declarative-error-location'
import { readHostLocale, readHostMessage } from './declarative-host-messages'
import type {
  OrcaBridge,
  OrcaColorScheme,
  OrcaDisposable,
  OrcaTheme
} from './declarative-runtime-types'

// Why: an update loop must not flood the host; ~one render per display frame is plenty.
export const MIN_RENDER_INTERVAL_MS = 16
// Renders the host has not acknowledged yet whose callbacks stay resolvable.
export const MAX_RETAINED_RENDERS = 32
// Why a ceiling: an older host never answers `ui.ready`, and the panel must still appear.
export const HYDRATION_TIMEOUT_MS = 3000

export function errorMessage(error: unknown): string {
  return sliceAtCodeUnitLimit(describePluginError(error), 4096)
}

export function defaultSchedule(flush: () => void, delayMs: number): void {
  if (delayMs > 0) {
    setTimeout(flush, delayMs)
  } else {
    queueMicrotask(flush)
  }
}

export function newDocumentId(now: number): string {
  return `${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function isCallable(value: unknown): value is (...args: unknown[]) => unknown {
  return typeof value === 'function'
}

/** Reactive host atoms for `env.theme` and `env.locale`, kept current from bridge events. */
export function createDeclarativeEnvAtoms(options: {
  colorScheme?: OrcaColorScheme
  locale?: string
  bridge: OrcaBridge | null
}): {
  themeAtom: OrcaAtom<OrcaTheme>
  localeAtom: OrcaAtom<string>
  subscriptions: OrcaDisposable[]
} {
  const theme = hostAtom<OrcaTheme>({ colorScheme: options.colorScheme ?? 'dark' })
  const locale = hostAtom<string>(
    readHostLocale(options.locale) ?? readHostLocale(options.bridge?.locale) ?? 'en'
  )
  const subscriptions: OrcaDisposable[] = options.bridge?.on
    ? [
        options.bridge.on('theme', (payload) => {
          const { colorScheme } = readHostMessage(payload)
          if (
            (colorScheme === 'light' || colorScheme === 'dark') &&
            read(theme.atom).colorScheme !== colorScheme
          ) {
            theme.set({ colorScheme })
          }
        }),
        options.bridge.on('locale', (payload) => {
          const next = readHostLocale(readHostMessage(payload).locale)
          if (next !== null && read(locale.atom) !== next) {
            locale.set(next)
          }
        })
      ]
    : []
  return { themeAtom: theme.atom, localeAtom: locale.atom, subscriptions }
}
