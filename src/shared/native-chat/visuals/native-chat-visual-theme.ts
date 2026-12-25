// Theme token CSS builder for inline visuals and file guests.
import { contrastRatio, mix, over, rgbaToHex, type Rgba } from '../../color/rgba-contrast'
import { parseTerminalColor } from '../../terminal-themes/terminal-title-contrast'

type VisualTokens = Readonly<Record<string, string>>
export type NativeChatVisualTheme = {
  colorScheme: 'light' | 'dark'
  tokens: VisualTokens
}

const CONNECTORS = ['--muted-foreground', '--border', '--chart-1']
const STROKES = [...CONNECTORS, '--chart-2', '--chart-3', '--chart-4', '--chart-5']
export const VISUAL_CONTRAST_COLORS: ReadonlySet<string> = new Set(['--background', ...STROKES])
const WHITE: Rgba = [255, 255, 255, 1]
const BLACK: Rgba = [0, 0, 0, 1]

function painted([r, g, b]: Rgba): Rgba {
  return [Math.round(r), Math.round(g), Math.round(b), 1]
}

function readableStroke(ink: Rgba, canvas: Rgba, minimum: number, others: Rgba[]): Rgba {
  const extreme = contrastRatio(WHITE, canvas) >= contrastRatio(BLACK, canvas) ? WHITE : BLACK
  let best = extreme
  let bestGap = 0
  // Try both directions so even identical white legend keys can separate on a dark canvas.
  for (let percent = 0; percent <= 100; percent += 2) {
    for (const target of [extreme, canvas]) {
      const candidate = percent === 0 ? ink : painted(mix(target, ink, percent))
      if (contrastRatio(candidate, canvas) < minimum) {
        continue
      }
      const gap = Math.min(...others.map((other) => contrastRatio(candidate, other)))
      if (gap >= 1.2) {
        return candidate
      }
      if (gap > bestGap) {
        best = candidate
        bestGap = gap
      }
    }
  }
  return best
}

function darkVisualTokens(tokens: VisualTokens): VisualTokens {
  const canvas = parseTerminalColor(tokens['--background'])
  if (!canvas || canvas[3] !== 1) {
    return tokens
  }
  const result = { ...tokens }
  const connectors: Rgba[] = []
  for (const name of STROKES) {
    const color = parseTerminalColor(tokens[name])
    if (!color) {
      continue
    }
    const composite = over(color, canvas)
    const ink = painted(composite)
    const minimum = name === '--muted-foreground' || name === '--border' ? 4.5 : 3
    const connector = CONNECTORS.includes(name)
    const stroke = readableStroke(ink, canvas, minimum, connector ? connectors : [])
    if (name === '--border') {
      result['--diagram-line'] = rgbaToHex(stroke)
    } else if (stroke !== ink || contrastRatio(composite, canvas) < minimum) {
      result[name] = rgbaToHex(stroke)
    }
    if (connector) {
      connectors.push(stroke)
    }
  }
  return result
}

// Sequence diagrams often use the same border token for lifelines and actor boxes.
const DIAGRAM_LINES = `
:where(
  svg :is(.lifeline, .actor-line, .connector, [marker-start], [marker-end]),
  svg:has(marker, [stroke-dasharray][stroke*="--chart-1"], [stroke-dasharray][stroke*="--muted-foreground"]) :is(line, path, polyline)
):where([stroke*="--border"]) { stroke: var(--diagram-line) }`

const TOKEN_NAME_PATTERN = /^--[a-z0-9-]+$/
/** Token values land inside a <style> block, so structural characters are stripped. */
export function nativeChatVisualThemeCss(theme: NativeChatVisualTheme): string {
  const declarations = [`color-scheme:${theme.colorScheme === 'dark' ? 'dark' : 'light'}`]
  const tokens = theme.colorScheme === 'dark' ? darkVisualTokens(theme.tokens) : theme.tokens
  for (const [name, value] of Object.entries(tokens)) {
    const clean = value.replaceAll(/[{}<>;\\]/g, '').trim()
    if (TOKEN_NAME_PATTERN.test(name) && clean.length > 0) {
      declarations.push(`${name}:${clean}`)
    }
  }
  const lines = theme.colorScheme === 'dark' && tokens['--diagram-line'] ? DIAGRAM_LINES : ''
  return `:root{${declarations.join(';')}}${lines}`
}
