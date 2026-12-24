import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import {
  extractAllOscTitleEntries,
  extractAllOscTitles,
  extractLastOscTitle
} from './osc-title-extraction'

const CHUNK_CHARS = 512 * 1024
const CHUNKS = 16

it.each([
  ['last title', (data: string) => extractLastOscTitle(data)],
  ['all titles', (data: string) => extractAllOscTitles(data)[0]],
  ['title entries', (data: string) => extractAllOscTitleEntries(data)[0].title]
])('a kept title does not keep its chunk in memory: %s', (_name, extract) => {
  setFlagsFromString('--expose-gc')
  const gc: () => void = runInNewContext('gc')
  const title = 'lone \ud800 and \ud83d\ude00 title'
  const kept: (string | null)[] = []
  const usedAfterGc = (): number => {
    gc()
    return process.memoryUsage().heapUsed
  }

  const before = usedAfterGc()
  for (let index = 0; index < CHUNKS; index += 1) {
    kept.push(extract(`\x1b]0;${title}\x07${'x'.repeat(CHUNK_CHARS)}`))
  }
  const retained = usedAfterGc() - before

  expect(kept).toEqual(Array.from({ length: CHUNKS }, () => title))
  expect(retained).toBeLessThan((CHUNKS * CHUNK_CHARS) / 2)
})
