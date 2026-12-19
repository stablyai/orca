import { describe, expect, it } from 'vitest'
import { extractTerminalFileLinkReadings } from './terminal-links'

describe('terminal git brace rename paths', () => {
  const renamed = (lineText: string) =>
    extractTerminalFileLinkReadings(lineText).repoRootGuesses.map(
      ({ pathText, startIndex, endIndex }) => [pathText, startIndex, endIndex]
    )

  it('guesses the renamed repo-root path on git stat and summary lines', () => {
    expect(renamed(' rename src/{old => new}/app.ts (100%)')).toEqual([['src/new/app.ts', 8, 31]])
    expect(renamed(' src/c/{ => button}/Button.tsx | 0')).toEqual([
      ['src/c/button/Button.tsx', 1, 30]
    ])
    expect(renamed(' rename src/{sub => }/app.ts (100%)')).toEqual([['src/app.ts', 8, 28]])
    expect(renamed(' src/my dir/{x y.ts => z w.ts} | 0')).toEqual([['src/my dir/z w.ts', 1, 30]])
  })

  it('links a binary rename from real git show --stat output', () => {
    expect(renamed(' assets/{img => icons}/logo.png | Bin')).toEqual([
      ['assets/icons/logo.png', 1, 31]
    ])
    expect(renamed(' assets/{img => icons}/logo.png | Bin 4 -> 9 bytes')).toEqual([
      ['assets/icons/logo.png', 1, 31]
    ])
    expect(renamed(' rename assets/{img => icons}/logo.png (100%)')).toEqual([
      ['assets/icons/logo.png', 8, 38]
    ])
  })

  it('reads past literal braces and pipes in path names', () => {
    expect(renamed(' a | b/{old => new}/a.ts | 0')).toEqual([['a | b/new/a.ts', 1, 24]])
    expect(renamed(' src/{group}/{old => new}/a.ts | 0')).toEqual([['src/{group}/new/a.ts', 1, 30]])
    expect(renamed(' src/x/{old => n}ew}/a.ts | 0')).toEqual([['src/x/n}ew/a.ts', 1, 25]])
    expect(renamed(' ...config/{old => new}/a.ts | 0')).toEqual([['...config/new/a.ts', 1, 28]])
    expect(renamed(' .../{old => new}/a.ts | 0')).toEqual([])
  })
})
