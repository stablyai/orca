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
function dotPath(geometry: DotGeometry, dot: number, cell: number): string {
  const { dot: size, corner: radius, columns, rowPitch } = geometry
  const top = (BOX - (2 * rowPitch + size)) / 2
  const x = (cell % GRID_COLUMNS) * BOX + columns[Math.floor(dot / 3)]! + radius
  const y = Math.floor(cell / GRID_COLUMNS) * BOX + top + (dot % 3) * rowPitch
  const side = round(size - 2 * radius)
  const corner = (dx: number, dy: number): string => `a${radius} ${radius} 0 0 1 ${dx} ${dy}`
  return `M${round(x)} ${round(y)}h${side}${corner(radius, radius)}v${side}${corner(-radius, radius)}h${-side}${corner(-radius, -radius)}v${-side}${corner(radius, -radius)}z`
}

function dotsPath(geometry: DotGeometry, mask: number, cell = 0): string {
  return [0, 1, 2, 3, 4, 5]
    .map((dot) => (mask & (1 << dot) ? dotPath(geometry, dot, cell) : ''))
    .join('')
}

const MASKS = Array.from(BRAILLE_FRAMES, (frame) => frame.charCodeAt(0) & 0b111111)

// Each frame, then its in-between, where only the changing dots are half lit.
function framePaths(geometry: DotGeometry): { lit: string; half: string } {
  return MASKS.reduce(
    (paths, mask, index) => {
      const next = MASKS[(index + 1) % MASKS.length]!
      return {
        lit:
          paths.lit +
          dotsPath(geometry, mask, 2 * index) +
          dotsPath(geometry, mask & next, 2 * index + 1),
        half: paths.half + dotsPath(geometry, mask ^ next, 2 * index + 1)
      }
    },
    { lit: '', half: '' }
  )
}

export const FRAMES = framePaths(REGULAR)
export const STILL = dotsPath(REGULAR, 0b111111)
export const LARGE_FRAMES = framePaths(LARGE)
export const LARGE_STILL = dotsPath(LARGE, 0b111111)
export const FRAME_COUNT = GRID_COLUMNS * GRID_ROWS
export const CYCLE_MS = (FRAME_COUNT * 1000) / 12
