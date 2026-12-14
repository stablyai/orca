// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { hexToRgb, luminance, over, rgbaToHex } from '../../color/rgba-contrast'
import { parseTerminalColor } from '../../terminal-themes/terminal-title-contrast'
import { nativeChatVisualThemeCss, type NativeChatVisualTheme } from './native-chat-visual-theme'

function visualStyle(theme: NativeChatVisualTheme): CSSStyleDeclaration {
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(nativeChatVisualThemeCss(theme))
  return (sheet.cssRules[0] as CSSStyleRule).style
}

function checkDarkStrokes(tokens: Record<string, string>): void {
  const style = visualStyle({ colorScheme: 'dark', tokens })
  const background = parseTerminalColor(style.getPropertyValue('--background'))!
  const strokes = new Set<string>()
  for (const name of Object.keys(tokens)) {
    if (name === '--background') {
      continue
    }
    const stroke = rgbaToHex(over(parseTerminalColor(style.getPropertyValue(name))!, background))
    const ratio = (luminance(hexToRgb(stroke)) + 0.05) / (luminance(background) + 0.05)
    expect.soft(ratio, name).toBeGreaterThanOrEqual(name === '--muted-foreground' ? 4.5 : 3)
    expect.soft(strokes.has(stroke), name).toBe(false)
    strokes.add(stroke)
  }
}

it('keeps dark diagram strokes readable and restores the unmodified light palette', () => {
  // main.css resolves the dark chat canvas to a 5% foreground mix, rounded down at half steps.
  checkDarkStrokes({
    '--background': '#151515',
    '--chart-1': '#8ec5ff',
    '--chart-2': '#2b7fff',
    '--chart-3': '#155dfc',
    '--chart-4': '#1447e6',
    '--chart-5': '#193cb8',
    '--muted-foreground': '#acacac',
    '--border': 'rgb(255 255 255 / 0.07)'
  })
  const tokens = {
    '--background': '#fff',
    '--chart-1': '#8ec5ff',
    '--muted-foreground': '#696969',
    '--border': '#e5e5e5'
  }
  const light = visualStyle({ colorScheme: 'light', tokens })
  for (const [name, value] of Object.entries(tokens)) {
    expect(light.getPropertyValue(name)).toBe(value)
  }
})

it('separates low-contrast strokes even when a custom dark theme gives them the same color', () => {
  checkDarkStrokes({
    '--background': '#24283b',
    '--chart-1': '#292e42',
    '--muted-foreground': '#292e42',
    '--border': '#292e42'
  })
})
