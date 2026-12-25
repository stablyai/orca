import { expect, it } from 'vitest'
import { createBellDetector } from './terminal-bell-detector'

it.each([
  {
    ending: 'BEL',
    chunks: ['\x07\x1b]0;~/repo', '/build\x07', '\x07'],
    bells: [true, false, true]
  },
  {
    ending: 'split ST and single-character ST',
    chunks: [
      '\x07\x07\x1b]0;~/repo',
      '/build\x1b',
      '\\\x07\x1b',
      ']0;other\x07',
      '\x07\x1b]0;title\x9c',
      '\x07'
    ],
    bells: [true, false, true, false, true, true]
  },
  {
    ending: 'BEL after a bell preceded by ESC, then an interrupted OSC',
    chunks: ['\x1b\x07\x1b]0;~/repo', '/build\x07', '\x07\x1b]0;partial', '\x1b[0m\x07'],
    bells: [true, false, true, true]
  }
])('keeps bell detection synchronized across chunks with $ending', ({ chunks, bells }) => {
  const detector = createBellDetector()

  expect(chunks.map((chunk) => detector.chunkContainsBell(chunk))).toEqual(bells)
})
