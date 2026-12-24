import {
  cssColorToOscRgb,
  terminalOscColorQueryReplies,
  type TerminalOscColorQueryReplyColors
} from '../../protocol/queries/terminal-osc-color-reply'
import { resolveConfiguredTerminalColors } from '../../../terminal-themes/terminal-theme-selection'
import {
  parseXColorSpec,
  terminalViewColorQueryReplyColors,
  validateTerminalViewAttributes,
  type TerminalViewAttributes
} from '../../protocol/queries/terminal-view-attributes'

// Last resort before this process is told anything: Orca's default dark terminal theme.
export const ORCA_DEFAULT_COLOR_QUERY_REPLY_COLORS: TerminalOscColorQueryReplyColors =
  resolveConfiguredTerminalColors(
    {
      theme: 'dark',
      terminalThemeDark: '',
      terminalUseSeparateLightTheme: false,
      terminalThemeLight: ''
    },
    true
  )

function answersBothSlots(
  colors: TerminalOscColorQueryReplyColors | null | undefined
): colors is TerminalOscColorQueryReplyColors {
  return !!colors && terminalOscColorQueryReplies(colors, [10, 11]) !== null
}

/** Wire payloads are untrusted; only a pair that can answer both OSC 10 and 11 is kept. */
export function normalizeColorQueryReplyColors(
  value: unknown
): TerminalOscColorQueryReplyColors | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const foreground = 'foreground' in value ? value.foreground : undefined
  const background = 'background' in value ? value.background : undefined
  if (typeof foreground !== 'string' || typeof background !== 'string') {
    return null
  }
  const colors = { foreground, background }
  return answersBothSlots(colors) ? colors : null
}

export function colorQueryReplyColorsEqual(
  a: TerminalOscColorQueryReplyColors | null,
  b: TerminalOscColorQueryReplyColors | null
): boolean {
  return a?.foreground === b?.foreground && a?.background === b?.background
}

// Each PTY-owning process serves one host; its viewer pushes one host-wide theme for all panes.
let hostColors: TerminalOscColorQueryReplyColors | null = null

/** A malformed push keeps the previous colours rather than blanking them. */
export function setPtyOwnerHostColors(value: unknown): void {
  hostColors = normalizeColorQueryReplyColors(value) ?? hostColors
}

export function getPtyOwnerHostColors(): TerminalOscColorQueryReplyColors | null {
  return hostColors
}

/** One paired client's current theme; its palette is kept only when it agrees with the colours. */
export type PtyOwnerLauncherTheme = {
  colors: TerminalOscColorQueryReplyColors
  attributes?: TerminalViewAttributes
}

/** Every connected paired client's theme, keyed as the launcherKey of the PTYs it pinned (daemon v76+). */
export type PtyOwnerLauncherThemes = Readonly<Record<string, PtyOwnerLauncherTheme>>

export const MAX_LAUNCHER_KEY_CHARS = 256

let launcherThemes = new Map<string, PtyOwnerLauncherTheme>()

export function normalizePtyOwnerLauncherTheme(value: unknown): PtyOwnerLauncherTheme | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const colors = normalizeColorQueryReplyColors('colors' in value ? value.colors : undefined)
  if (!colors) {
    return null
  }
  const attributes = validateTerminalViewAttributes(
    'attributes' in value ? value.attributes : undefined
  )
  const agrees =
    attributes && sameThemeColors(terminalViewColorQueryReplyColors(attributes), colors)
  return { colors, ...(agrees ? { attributes } : {}) }
}

/** Same foreground and background whatever CSS spelling each side used. */
export function sameThemeColors(
  a: TerminalOscColorQueryReplyColors,
  b: TerminalOscColorQueryReplyColors
): boolean {
  const key = (colors: TerminalOscColorQueryReplyColors): string =>
    JSON.stringify(
      [colors.foreground, colors.background].map((color) =>
        parseXColorSpec(cssColorToOscRgb(color) ?? '')
      )
    )
  return key(a) === key(b)
}

/** The whole set replaces the last one, so a client that left stops pinning; a malformed push keeps the previous set. */
export function setPtyOwnerLauncherThemes(value: unknown): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return
  }
  const next = new Map<string, PtyOwnerLauncherTheme>()
  for (const [key, entry] of Object.entries(value)) {
    const theme =
      key.length <= MAX_LAUNCHER_KEY_CHARS ? normalizePtyOwnerLauncherTheme(entry) : null
    if (theme) {
      next.set(key, theme)
    }
  }
  launcherThemes = next
}

export function getPtyOwnerLauncherTheme(key: string): PtyOwnerLauncherTheme | undefined {
  return launcherThemes.get(key)
}

/** A launching client's theme pins its PTY; otherwise the host-wide viewer theme overrides spawn colors so old panes
 * track theme changes; use the default before any viewer reports. */
export function resolvePtyOwnerColorQueryColors(
  host: TerminalOscColorQueryReplyColors | null | undefined,
  spawn: TerminalOscColorQueryReplyColors | null | undefined,
  launcher?: TerminalOscColorQueryReplyColors | null
): TerminalOscColorQueryReplyColors {
  return [launcher, host, spawn].find(answersBothSlots) ?? ORCA_DEFAULT_COLOR_QUERY_REPLY_COLORS
}
