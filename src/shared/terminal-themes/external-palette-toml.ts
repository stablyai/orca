import type { TerminalColorOverrides } from './terminal-color-overrides'
import {
  hasUsableTerminalThemeColors,
  inferTerminalThemeMode,
  normalizeTerminalThemeName,
  type TerminalCustomTheme,
  type TerminalCustomThemeMode
} from './terminal-custom-themes'

export const EXTERNAL_LIVE_THEME_ID = 'external:live'
export const DEFAULT_EXTERNAL_THEME_NAME = 'System Palette'

const STRICT_HEX_RE = /^#[0-9a-fA-F]{6}$/
const TOML_PAIR_RE = /^([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')\s*(?:#.*)?$/
const META_KEYS = new Set(['mode', 'name'])

// Order matters: earlier aliases win when a file supplies both standard and fallback keys.
// colorN: ANSI slots in older Omarchy themes and in palettes Omarchy generates from alacritty.toml.
const PALETTE_KEY_MAP: readonly (readonly [keyof TerminalColorOverrides, readonly string[]])[] = [
  ['background', ['background']],
  ['foreground', ['foreground']],
  ['selectionBackground', ['selection_background', 'selection']],
  ['selectionForeground', ['selection_foreground']],
  ['cursor', ['cursor', 'accent', 'bright_foreground']],
  ['cursorAccent', ['cursor_accent']],
  ['black', ['black', 'color0', 'darker_background', 'dark_background']],
  ['red', ['red', 'color1']],
  ['green', ['green', 'color2']],
  ['yellow', ['yellow', 'color3']],
  ['blue', ['blue', 'color4', 'accent']],
  ['magenta', ['magenta', 'color5']],
  ['cyan', ['cyan', 'color6']],
  ['white', ['white', 'color7', 'light_foreground']],
  ['brightBlack', ['bright_black', 'color8', 'muted', 'dark_foreground', 'lighter_background']],
  ['brightRed', ['bright_red', 'color9']],
  ['brightGreen', ['bright_green', 'color10']],
  ['brightYellow', ['bright_yellow', 'color11']],
  ['brightBlue', ['bright_blue', 'color12']],
  ['brightMagenta', ['bright_magenta', 'color13']],
  ['brightCyan', ['bright_cyan', 'color14']],
  ['brightWhite', ['bright_white', 'color15', 'bright_foreground']]
]

const RECOGNIZED_COLOR_KEYS = new Set(PALETTE_KEY_MAP.flatMap(([, aliases]) => aliases))

export type ParseExternalPaletteOptions = {
  sourceLabel?: string
  importedAt?: string
}

/**
 * Parses a flat `key = "value"` TOML palette (e.g. `~/.config/orca/theme.toml` or Omarchy's
 * `colors.toml`) into a `TerminalCustomTheme`. Returns null on syntax errors, unrendered
 * template placeholders (`{{ ... }}`), invalid hex colors on recognized keys, or incomplete palettes.
 */
export function parseExternalPaletteToml(
  content: string,
  options: ParseExternalPaletteOptions = {}
): TerminalCustomTheme | null {
  if (content.includes('{{') || content.includes('}}')) {
    return null
  }

  const raw: Record<string, string> = {}
  const seenKeys = new Set<string>()
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    const match = TOML_PAIR_RE.exec(trimmed)
    if (!match) {
      return null
    }
    const key = match[1].toLowerCase()
    if (seenKeys.has(key)) {
      return null
    }
    seenKeys.add(key)
    const value = (match[2] ?? match[3] ?? '').trim()
    if (RECOGNIZED_COLOR_KEYS.has(key)) {
      if (!STRICT_HEX_RE.test(value)) {
        return null
      }
      raw[key] = value.toLowerCase()
    } else if (META_KEYS.has(key)) {
      raw[key] = value
    }
  }

  const terminal: TerminalColorOverrides = {}
  for (const [targetKey, aliases] of PALETTE_KEY_MAP) {
    for (const alias of aliases) {
      const color = raw[alias]
      if (color) {
        terminal[targetKey] = color
        break
      }
    }
  }

  if (!hasUsableTerminalThemeColors(terminal)) {
    return null
  }

  let mode: TerminalCustomThemeMode
  if ('mode' in raw) {
    const normalizedMode = raw.mode.toLowerCase()
    if (normalizedMode !== 'dark' && normalizedMode !== 'light') {
      return null
    }
    mode = normalizedMode
  } else {
    mode = inferTerminalThemeMode(terminal.background)
  }

  const name = raw.name
    ? normalizeTerminalThemeName(raw.name, DEFAULT_EXTERNAL_THEME_NAME)
    : DEFAULT_EXTERNAL_THEME_NAME

  return {
    id: EXTERNAL_LIVE_THEME_ID,
    name,
    source: 'manual',
    mode,
    terminal,
    importedAt: options.importedAt ?? new Date(0).toISOString(),
    ...(options.sourceLabel ? { sourceLabel: options.sourceLabel } : {})
  }
}
