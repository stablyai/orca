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

  it('maps the color0..color15 keys of an older Omarchy colors.toml to the ANSI palette', () => {
    const parsed = parseExternalPaletteToml(`
accent = "#7aa2f7"
cursor = "#c0caf5"
foreground = "#a9b1d6"
background = "#1a1b26"
selection_foreground = "#c0caf5"
selection_background = "#7aa2f7"

color0 = "#32344a"
color1 = "#f7768e"
color2 = "#9ece6a"
color3 = "#e0af68"
color4 = "#7aa2f8"
color5 = "#ad8ee6"
color6 = "#449dab"
color7 = "#787c99"
color8 = "#444b6a"
color9 = "#ff7a93"
color10 = "#b9f27c"
color11 = "#ff9e64"
color12 = "#7da6ff"
color13 = "#bb9af7"
color14 = "#0db9d7"
color15 = "#acb0d0"
`)

    expect(parsed?.terminal).toEqual({
      background: '#1a1b26',
      foreground: '#a9b1d6',
      selectionBackground: '#7aa2f7',
      selectionForeground: '#c0caf5',
      cursor: '#c0caf5',
      black: '#32344a',
      red: '#f7768e',
      green: '#9ece6a',
      yellow: '#e0af68',
      blue: '#7aa2f8',
      magenta: '#ad8ee6',
      cyan: '#449dab',
      white: '#787c99',
      brightBlack: '#444b6a',
      brightRed: '#ff7a93',
      brightGreen: '#b9f27c',
      brightYellow: '#ff9e64',
      brightBlue: '#7da6ff',
      brightMagenta: '#bb9af7',
      brightCyan: '#0db9d7',
      brightWhite: '#acb0d0'
    })
  })

  it('supports generic theme.toml keys, single quotes, custom name, and mode inference', () => {
    const lightToml = `
      # Generic Linux palette (e.g. Stylix / matugen)
      name = 'Catppuccin Latte'
      background = "#EFF1F5" # inline comment
      foreground = '#4C4F69'
      cursor = "#DC8A78"
      selection_background = "#ACB0BE"
      black = "#5C5F77"
      red = "#D20F39"
      blue = "#1E66F5"
      bright_black = "#6C6F85"
      bright_white = "#BCC0CC"
    `

    const parsed = parseExternalPaletteToml(lightToml, { sourceLabel: 'theme.toml' })
    expect(parsed).toMatchObject({
      id: EXTERNAL_LIVE_THEME_ID,
      name: 'Catppuccin Latte',
      source: 'manual',
      mode: 'light',
      sourceLabel: 'theme.toml',
      terminal: {
        background: '#eff1f5',
        foreground: '#4c4f69',
        cursor: '#dc8a78',
        selectionBackground: '#acb0be',
        black: '#5c5f77',
        red: '#d20f39',
        blue: '#1e66f5',
        brightBlack: '#6c6f85',
        brightWhite: '#bcc0cc'
      }
    })

    const darkInferred = parseExternalPaletteToml(`
      background = "#101218"
      foreground = "#e6e9ef"
      blue = "#7aa2f7"
    `)
    expect(darkInferred?.mode).toBe('dark')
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

  it('rejects duplicate keys', () => {
    expect(
      parseExternalPaletteToml(`
        background = "#1a1b26"
        background = "#000000"
        foreground = "#a9b1d6"
        blue = "#7aa2f7"
      `)
    ).toBeNull()

    expect(
      parseExternalPaletteToml(`
        Background = "#1a1b26"
        background = "#1a1b26"
        foreground = "#a9b1d6"
        blue = "#7aa2f7"
      `)
    ).toBeNull()

    expect(
      parseExternalPaletteToml(`
        mode = "dark"
        mode = "light"
        background = "#1a1b26"
        foreground = "#a9b1d6"
        blue = "#7aa2f7"
      `)
    ).toBeNull()

    expect(
      parseExternalPaletteToml(`
        orange = "#eb927b"
        orange = "#ff9e64"
        background = "#1a1b26"
        foreground = "#a9b1d6"
        blue = "#7aa2f7"
      `)
    ).toBeNull()
  })
})
