const BRAILLE_FRAMES = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
export const BOX = 12
type DotGeometry = { dot: number; corner: number; columns: [number, number]; rowPitch: number }
const REGULAR: DotGeometry = { dot: 2, corner: 0.4, columns: [3, 7], rowPitch: 10 / 3 }
const LARGE: DotGeometry = { dot: 2.8, corner: 0.55, columns: [2.2, 7], rowPitch: 4 }
// Folded: one long row wastes most of its GPU raster tiles. Cells sit a box apart, so a step moves whole pixels at 1x.
export const GRID_COLUMNS = 5
export const GRID_ROWS = 4

// Every mark parses these paths, so keep the numbers short.
const round = (value: number): number => Math.round(value * 100) / 100

// Bit n of a braille character is dot n+1: 1-3 run down the left column, 4-6 down the right.
function dotPath(geometry: DotGeometry, dot: number, cell: number, gridColumns: number): string {
  const { dot: size, corner: radius, columns, rowPitch } = geometry
  const top = (BOX - (2 * rowPitch + size)) / 2
  const x = (cell % gridColumns) * BOX + columns[Math.floor(dot / 3)]! + radius
  const y = Math.floor(cell / gridColumns) * BOX + top + (dot % 3) * rowPitch
  const side = round(size - 2 * radius)
  const corner = (dx: number, dy: number): string => `a${radius} ${radius} 0 0 1 ${dx} ${dy}`
  return `M${round(x)} ${round(y)}h${side}${corner(radius, radius)}v${side}${corner(-radius, radius)}h${-side}${corner(-radius, -radius)}v${-side}${corner(radius, -radius)}z`
}

const MASKS = Array.from(BRAILLE_FRAMES, (frame) => frame.charCodeAt(0) & 0b111111)

// Each mask lasts 1/6 second. Keep steady dots lit and fade the others in equal steps.
// Group all dots at one brightness into a single path, regardless of the sheet size.
export function brailleSheet(steps: 2 | 10, large = false) {
  const geometry = large ? LARGE : REGULAR
  const columns = (MASKS.length * steps) / GRID_ROWS
  const paths = Array<string>(steps).fill('')
  for (const [index, mask] of MASKS.entries()) {
    const next = MASKS[(index + 1) % MASKS.length]!
    for (let step = 0; step < steps; step++) {
      for (let dot = 0; dot < 6; dot++) {
        const from = (mask >> dot) & 1
        const to = (next >> dot) & 1
        const level = from * (steps - step) + to * step
        if (level > 0) {
          paths[steps - level] += dotPath(geometry, dot, index * steps + step, columns)
        }
      }
    }
  }
  return { columns, paths }
}

function still(geometry: DotGeometry): string {
  return Array.from({ length: 6 }, (_, dot) => dotPath(geometry, dot, 0, GRID_COLUMNS)).join('')
}

const normal = brailleSheet(2)
const large = brailleSheet(2, true)
export const FRAMES = { lit: normal.paths[0]!, half: normal.paths[1]! }
export const STILL = still(REGULAR)
export const LARGE_FRAMES = { lit: large.paths[0]!, half: large.paths[1]! }
export const LARGE_STILL = still(LARGE)
export const FRAME_COUNT = GRID_COLUMNS * GRID_ROWS
export const CYCLE_MS = (FRAME_COUNT * 1000) / 12
