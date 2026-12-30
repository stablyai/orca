import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

type ThemeFile = { tokens: Record<string, string> }

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255)
  const linear = channels.map((channel) =>
    channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  )
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!
}

function contrast(left: string, right: string): number {
  const [lighter, darker] = [luminance(left), luminance(right)].sort((a, b) => b - a)
  return (lighter! + 0.05) / (darker! + 0.05)
}

describe('bundled theme selected-row contrast', () => {
  it('keeps GitHub Dark Default accent visible on its popover surface', () => {
    const file = new URL(
      '../../../../resources/plugins/launch/stablyai.orca-github-vscode-theme/themes/github-dark-default.json',
      import.meta.url
    )
    const theme = JSON.parse(readFileSync(file, 'utf8')) as ThemeFile

    expect(contrast(theme.tokens['--accent']!, theme.tokens['--popover']!)).toBeGreaterThanOrEqual(
      1.1
    )
  })
})
