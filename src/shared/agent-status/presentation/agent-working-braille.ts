const BRAILLE_FRAMES = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
export const BOX = 12
const DOT = 2
const CORNER = 0.4
const COLUMNS = [3, 7]
const ROW_PITCH = 10 / 3
const TOP = (BOX - (2 * ROW_PITCH + DOT)) / 2
// Folded: one long row wastes most of its GPU raster tiles. Cells sit a box apart, so a step moves whole pixels at 1x.
export const GRID_COLUMNS = 5
export const GRID_ROWS = 4

// Every mark parses these paths, so keep the numbers short.
const round = (value: number): number => Math.round(value * 100) / 100

// Bit n of a braille character is dot n+1: 1-3 run down the left column, 4-6 down the right.
function dotPath(dot: number, cell: number, columns: number): string {
  const x = (cell % columns) * BOX + COLUMNS[Math.floor(dot / 3)]! + CORNER
  const y = Math.floor(cell / columns) * BOX + TOP + (dot % 3) * ROW_PITCH
  const side = round(DOT - 2 * CORNER)
  const corner = (dx: number, dy: number): string => `a${CORNER} ${CORNER} 0 0 1 ${dx} ${dy}`
  return `M${round(x)} ${round(y)}h${side}${corner(CORNER, CORNER)}v${side}${corner(-CORNER, CORNER)}h${-side}${corner(-CORNER, -CORNER)}v${-side}${corner(CORNER, -CORNER)}z`
}

const MASKS = Array.from(BRAILLE_FRAMES, (frame) => frame.charCodeAt(0) & 0b111111)

// Each mask lasts 1/6 second. Keep steady dots lit and fade the others in equal steps.
// Group all dots at one brightness into a single path, regardless of the sheet size.
export function brailleSheet(steps: 2 | 10) {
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
          paths[steps - level] += dotPath(dot, index * steps + step, columns)
        }
      }
    }
  }
  return { columns, paths }
}

const normal = brailleSheet(2)
export const FRAMES = { lit: normal.paths[0]!, half: normal.paths[1]! }
export const STILL = Array.from({ length: 6 }, (_, dot) => dotPath(dot, 0, GRID_COLUMNS)).join('')
export const FRAME_COUNT = GRID_COLUMNS * GRID_ROWS
export const CYCLE_MS = (FRAME_COUNT * 1000) / 12
