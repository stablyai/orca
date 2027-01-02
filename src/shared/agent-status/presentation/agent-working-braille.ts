const BRAILLE_FRAMES = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
export const BOX = 12
const DOT = 2.8
const CORNER = 0.55
const COLUMNS = [2.2, 7]
const ROW_PITCH = 4
const TOP = (BOX - (2 * ROW_PITCH + DOT)) / 2
// Folded: one long row wastes most of its GPU raster tiles. Cells sit a box apart, so a step moves whole pixels at 1x.
export const GRID_COLUMNS = 5
export const GRID_ROWS = 4

// Every mark parses these paths, so keep the numbers short.
const round = (value: number): number => Math.round(value * 100) / 100

// Bit n of a braille character is dot n+1: 1-3 run down the left column, 4-6 down the right.
function dotPath(dot: number, cell: number): string {
  const x = (cell % GRID_COLUMNS) * BOX + COLUMNS[Math.floor(dot / 3)]! + CORNER
  const y = Math.floor(cell / GRID_COLUMNS) * BOX + TOP + (dot % 3) * ROW_PITCH
  const side = round(DOT - 2 * CORNER)
  const corner = (dx: number, dy: number): string => `a${CORNER} ${CORNER} 0 0 1 ${dx} ${dy}`
  return `M${round(x)} ${round(y)}h${side}${corner(CORNER, CORNER)}v${side}${corner(-CORNER, CORNER)}h${-side}${corner(-CORNER, -CORNER)}v${-side}${corner(CORNER, -CORNER)}z`
}

function dotsPath(mask: number, cell = 0): string {
  return [0, 1, 2, 3, 4, 5].map((dot) => (mask & (1 << dot) ? dotPath(dot, cell) : '')).join('')
}

const MASKS = Array.from(BRAILLE_FRAMES, (frame) => frame.charCodeAt(0) & 0b111111)

// Each frame, then its in-between, where only the changing dots are half lit.
export const FRAMES = MASKS.reduce(
  (paths, mask, index) => {
    const next = MASKS[(index + 1) % MASKS.length]!
    return {
      lit: paths.lit + dotsPath(mask, 2 * index) + dotsPath(mask & next, 2 * index + 1),
      half: paths.half + dotsPath(mask ^ next, 2 * index + 1)
    }
  },
  { lit: '', half: '' }
)

export const STILL = dotsPath(0b111111)
export const FRAME_COUNT = GRID_COLUMNS * GRID_ROWS
export const CYCLE_MS = (FRAME_COUNT * 1000) / 12
