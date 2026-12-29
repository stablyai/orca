import { describe, expect, it } from 'vitest'
import {
  DEFAULT_EXTERNAL_THEME_NAME,
  EXTERNAL_LIVE_THEME_ID,
  parseExternalPaletteToml
} from './external-palette-toml'
import { normalizeTerminalCustomThemes } from './terminal-custom-themes'

const OMARCHY_COLORS_TOML = `
# Tokyo Night sample
mode = "dark"

accent = "#7aa2f7"
selection = "#292e42"
muted = "#414868"

background = "#1a1b26"
dark_background = "#13141c"
darker_background = "#0e0e14"
lighter_background = "#24283b"

foreground = "#a9b1d6"
dark_foreground = "#565f89"
light_foreground = "#b4bee6"
bright_foreground = "#c0caf5"

red = "#f7768e"
yellow = "#e0af68"
orange = "#eb927b"
green = "#9ece6a"
cyan = "#449dab"
blue = "#7aa2f7"
magenta = "#ad8ee6"
brown = "#75493d"

bright_red = "#ff7a93"
bright_yellow = "#ff9e64"
bright_green = "#b9f27c"
bright_cyan = "#0db9d7"
bright_blue = "#7da6ff"
bright_magenta = "#bb9af7"
`

describe('parseExternalPaletteToml', () => {
  it('maps an Omarchy colors.toml palette and round-trips through normalizeTerminalCustomThemes', () => {
    const parsed = parseExternalPaletteToml(OMARCHY_COLORS_TOML, {
      sourceLabel: 'Omarchy',
      importedAt: '2026-01-01T00:00:00.000Z'
    })

    expect(parsed).toEqual({
      id: EXTERNAL_LIVE_THEME_ID,
      name: DEFAULT_EXTERNAL_THEME_NAME,
      source: 'manual',
      mode: 'dark',
      sourceLabel: 'Omarchy',
      importedAt: '2026-01-01T00:00:00.000Z',
      terminal: {
        background: '#1a1b26',
        foreground: '#a9b1d6',
        selectionBackground: '#292e42',
        cursor: '#7aa2f7',
        black: '#0e0e14',
        red: '#f7768e',
        green: '#9ece6a',
        yellow: '#e0af68',
        blue: '#7aa2f7',
        magenta: '#ad8ee6',
        cyan: '#449dab',
        white: '#b4bee6',
        brightBlack: '#414868',
        brightRed: '#ff7a93',
        brightGreen: '#b9f27c',
        brightYellow: '#ff9e64',
        brightBlue: '#7da6ff',
        brightMagenta: '#bb9af7',
        brightCyan: '#0db9d7',
        brightWhite: '#c0caf5'
      }
    })
    expect(normalizeTerminalCustomThemes([parsed])).toEqual([parsed])
  })

  it('rejects unrendered templates, invalid hex colors, malformed lines, and incomplete palettes', () => {
    expect(
      parseExternalPaletteToml(`
        background = "{{ background }}"
        foreground = "#a9b1d6"
        blue = "#7aa2f7"
      `)
    ).toBeNull()

    expect(
      parseExternalPaletteToml(`
        background = "#1a1"
        foreground = "#a9b1d6"
        blue = "#7aa2f7"
      `)
    ).toBeNull()

    expect(
      parseExternalPaletteToml(`
        background = "1a1b26"
        foreground = "#a9b1d6"
        blue = "#7aa2f7"
      `)
    ).toBeNull()

    expect(
      parseExternalPaletteToml(`
        background = "#1a1b26"
        foreground = "#a9b1d6
        blue = "#7aa2f7"
      `)
    ).toBeNull()

    expect(
      parseExternalPaletteToml(`
        mode = "da"
        background = "#1a1b26"
        foreground = "#a9b1d6"
        blue = "#7aa2f7"
      `)
    ).toBeNull()

    expect(
      parseExternalPaletteToml(`
        background = "#1a1b26"
        foreground = "#a9b1d6"
      `)
    ).toBeNull()
  })
})
