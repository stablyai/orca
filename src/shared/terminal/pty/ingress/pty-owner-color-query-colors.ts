import {
  terminalOscColorQueryReplies,
  type TerminalOscColorQueryReplyColors
} from '../../protocol/queries/terminal-osc-color-reply'
import {
  validateTerminalViewAttributes,
  type TerminalViewAttributes
} from '../../protocol/queries/terminal-view-attributes'
import { resolveConfiguredTerminalColors } from '../../../terminal-themes/terminal-theme-selection'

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

// Each connected paired device's current theme; the PTYs it created answer with it.
const deviceThemes = new Map<string, TerminalViewAttributes>()

export function getPtyOwnerDeviceThemes(): ReadonlyMap<string, TerminalViewAttributes> {
  return deviceThemes
}

/** Travels beside `colors` in setColorQueryReplyColors; older daemons ignore it. */
export type PtyOwnerDeviceThemesUpdate = {
  /** By device id; null forgets the device. */
  deviceThemes?: unknown
  /** Also forget every device the update leaves out. */
  replaceDeviceThemes?: boolean
}

export function applyPtyOwnerDeviceThemes(update: PtyOwnerDeviceThemesUpdate): void {
  if (!update.deviceThemes || typeof update.deviceThemes !== 'object') {
    return
  }
  if (update.replaceDeviceThemes) {
    deviceThemes.clear()
  }
  for (const [deviceId, value] of Object.entries(update.deviceThemes)) {
    const theme = validateTerminalViewAttributes(value)
    if (theme) {
      deviceThemes.set(deviceId, theme)
    } else {
      deviceThemes.delete(deviceId)
    }
  }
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
