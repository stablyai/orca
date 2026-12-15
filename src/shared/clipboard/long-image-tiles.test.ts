import { describe, expect, it } from 'vitest'
import {
  LONG_IMAGE_TILE_MIN_WIDTH_PX,
  LONG_IMAGE_TILE_OVERLAP_PX,
  longImageTileCount,
  longImageTileIsLegible,
  longImageTiles
} from './long-image-tiles'

describe('longImageTiles', () => {
  it('keeps a normal screenshot as one full-cover tile, so its scale is unchanged (#52258)', () => {
    expect(longImageTiles({ width: 1170, height: 2532 }, 2000)).toEqual([
      { x: 0, y: 0, width: 1170, height: 2532 }
    ])
  })

  it('keeps a wide image as one tile instead of splitting on width', () => {
    expect(longImageTiles({ width: 4000, height: 2000 }, 2000)).toEqual([
      { x: 0, y: 0, width: 4000, height: 2000 }
    ])
  })

  it('tiles a 1080x9200 screenshot into 2000-tall tiles that keep the full width (#52258)', () => {
    const tiles = longImageTiles({ width: 1080, height: 9200 }, 2000)
    expect(tiles.length).toBeGreaterThan(1)
    for (const tile of tiles) {
      expect(tile.width).toBe(1080)
      expect(tile.height).toBeLessThanOrEqual(2000)
      expect(longImageTileIsLegible(tile)).toBe(true)
    }
    // The first tile covers from the top; the last ends at the bottom.
    expect(tiles[0]).toMatchObject({ x: 0, y: 0 })
    expect(tiles.at(-1)!.y + tiles.at(-1)!.height).toBe(9200)
  })

  it('overlaps neighbouring tiles by the seam overlap, so no line is cut in both (#52258)', () => {
    const tiles = longImageTiles({ width: 1080, height: 9200 }, 2000)
    const step = 2000 - LONG_IMAGE_TILE_OVERLAP_PX
    for (const [index, tile] of tiles.entries()) {
      if (index === 0) {
        continue
      }
      expect(tile.y).toBe(index * step)
      expect(tiles[index - 1].y + tiles[index - 1].height - tile.y).toBe(LONG_IMAGE_TILE_OVERLAP_PX)
    }
  })

  it('covers every source row, with no gap between tiles', () => {
    const tiles = longImageTiles({ width: 1080, height: 9200 }, 2000)
    for (const [index, tile] of tiles.entries()) {
      if (index === 0) {
        continue
      }
      expect(tile.y).toBeLessThanOrEqual(tiles[index - 1].y + tiles[index - 1].height)
    }
  })

  it('does not tile an image only slightly above the aspect threshold', () => {
    expect(longImageTiles({ width: 1000, height: 3000 }, 2000)).toEqual([
      { x: 0, y: 0, width: 1000, height: 3000 }
    ])
  })

  it('reports a strip too narrow to read as illegible rather than pretending tiles helped', () => {
    const [tile] = longImageTiles({ width: 200, height: 4000 }, 2000)
    expect(longImageTileIsLegible(tile)).toBe(false)
    expect(LONG_IMAGE_TILE_MIN_WIDTH_PX).toBe(700)
  })

  it('returns no tiles for a degenerate size', () => {
    expect(longImageTiles({ width: 0, height: 9000 }, 2000)).toEqual([])
    expect(longImageTiles({ width: 1080, height: 0 }, 2000)).toEqual([])
    expect(longImageTileCount({ width: 0, height: 9000 }, 2000)).toBe(0)
  })

  it('computes tile count in O(1) matching longImageTiles length, including extreme heights', () => {
    for (const size of [
      { width: 1170, height: 2532 },
      { width: 1080, height: 3900 },
      { width: 1080, height: 3901 },
      { width: 1080, height: 9200 },
      { width: 1080, height: 37500 }
    ]) {
      expect(longImageTileCount(size, 2000)).toBe(longImageTiles(size, 2000).length)
    }
    expect(longImageTileCount({ width: 1080, height: 3_800_000 }, 2000)).toBe(2000)
  })
})
