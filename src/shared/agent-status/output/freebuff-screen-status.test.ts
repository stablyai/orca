import { describe, expect, it } from 'vitest'
import {
  FreebuffScreenStatusTracker,
  readFreebuffScreenStatus,
  splitFreebuffScreenUpdates
} from './freebuff-screen-status'
import type { ParsedAgentStatusPayload } from '../contracts/agent-status-types'
import { extractLastOscTitle } from '../title/osc-title-extraction'
import { extractOscTitleScanTail } from '../title/osc-title-scan-tail'
import { advancePartialEscapeTail } from '../../terminal/protocol/escape/terminal-partial-escape-tail'

const WORKING_SCREEN = {
  alternate: true,
  lines: [
    'thinking...',
    '╭──────────╮',
    '│          │',
    '╰──────────╯',
    '/model to change   Chat: 1'
  ]
}

const DONE_SCREEN = {
  alternate: true,
  lines: [
    '5m left  End session',
    '╭──────────╮',
    '│          │',
    '╰──────────╯',
    '/model to change   Chat: 1'
  ]
}

/** Exact pre-optimization splitter copied as a differential oracle. */
function legacySplitFreebuffScreenUpdates(data: string, pendingEscape: string): string[] {
  const input = pendingEscape + data
  const chunks: string[] = []
  let start = 0
  // oxlint-disable-next-line no-control-regex -- Terminal protocol delimiters contain ESC and BEL.
  for (const match of input.matchAll(/\x1b\[\?2026l/g)) {
    const end = match.index + match[0].length - pendingEscape.length
    if (end > start) {
      chunks.push(data.slice(start, end))
    }
    start = Math.max(start, end)
  }
  if (start < data.length) {
    chunks.push(data.slice(start))
  }
  return chunks
}

/** Exact pre-optimization Freebuff tracker copied as a differential oracle. */
class LegacyFreebuffScreenStatusTracker {
  private titleTail = ''
  private frameTail = ''
  private insideFrame = false
  private identified: boolean
  private prompt = ''
  private previous: string | null = null
  private worked = false

  constructor(identified = false) {
    this.identified = identified
  }

  observe(
    data: string,
    readScreen: () => { lines: readonly string[]; alternate: boolean }
  ): ParsedAgentStatusPayload | null {
    const titleInput = this.titleTail + data
    this.titleTail = extractOscTitleScanTail(titleInput)
    const title = extractLastOscTitle(titleInput)
    if (title?.startsWith('Freebuff: ')) {
      this.identified = true
      this.prompt = title.slice('Freebuff: '.length)
    }
    const frameInput = this.frameTail + data
    // oxlint-disable-next-line no-control-regex -- Terminal protocol delimiters contain ESC and BEL.
    for (const match of frameInput.matchAll(/\x1b\[\?2026([hl])/g)) {
      this.insideFrame = match[1] === 'h'
    }
    this.frameTail = advancePartialEscapeTail(this.frameTail, data)
    if (!this.identified || this.insideFrame || this.frameTail.length > 0) {
      return null
    }
    const { lines, alternate } = readScreen()
    const result = readFreebuffScreenStatus(lines, alternate)
    if (!result) {
      return null
    }
    if (result.sessionBoundary) {
      this.prompt = ''
      this.worked = false
    }
    const payload: ParsedAgentStatusPayload = {
      ...result,
      agentType: 'freebuff',
      prompt: this.prompt,
      ...(result.state === 'done' && !this.worked ? { sessionBoundary: true } : {})
    }
    if (result.state === 'working' || result.state === 'waiting') {
      this.worked = true
    }
    const signature = JSON.stringify(payload)
    if (signature === this.previous) {
      return null
    }
    this.previous = signature
    return payload
  }
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const PRE_ID_TOKENS = [
  '\x1b[32mINFO\x1b[0m log line\r\n',
  '\r\x1b[2K⠋ working…\r\n',
  '\x1b]0;zsh\x07',
  '\x1b]2;bash\x1b\\',
  '\x1b[38;2;10;20;30mcolor\x1b[0m',
  'plain text '
]

const FREEBUFF_TOKENS = [
  '\x1b]0;Freebuff: fix parser\x07',
  '\x1b]2;Freebuff: run tests\x1b\\',
  '\x1b]0;other title\x07',
  '\x1b[?2026hframe\x1b[?2026l',
  '\x1b[?2026h',
  '\x1b[?2026l',
  '\x1b[31mred\x1b[0m\r\n',
  'body\r\n'
]

function randomSplit(rand: () => number, stream: string): string[] {
  const chunks: string[] = []
  let pos = 0
  while (pos < stream.length) {
    const size = rand() < 0.6 ? 1 + Math.floor(rand() * 4) : 5 + Math.floor(rand() * 18)
    chunks.push(stream.slice(pos, pos + size))
    pos += size
  }
  return chunks
}

describe('Freebuff scanner old-vs-new differential equivalence', () => {
  it('matches legacySplitFreebuffScreenUpdates across randomized streams and split seams', () => {
    const rand = mulberry32(0x53428_10)
    expect(splitFreebuffScreenUpdates('', '')).toEqual(legacySplitFreebuffScreenUpdates('', ''))
    for (let trial = 0; trial < 80; trial += 1) {
      let stream = ''
      for (let i = 0; i < 16; i += 1) {
        const pool = rand() < 0.5 ? PRE_ID_TOKENS : FREEBUFF_TOKENS
        stream += pool[Math.floor(rand() * pool.length)]
      }
      let tail = ''
      for (const chunk of randomSplit(rand, stream)) {
        expect(splitFreebuffScreenUpdates(chunk, tail)).toEqual(
          legacySplitFreebuffScreenUpdates(chunk, tail)
        )
        tail = advancePartialEscapeTail(tail, chunk)
      }
    }
  })

  it('matches LegacyFreebuffScreenStatusTracker across randomized streams and chunk splits', () => {
    const rand = mulberry32(0x53428_11)
    for (const startIdentified of [false, true]) {
      for (let trial = 0; trial < 50; trial += 1) {
        let stream = ''
        if (!startIdentified) {
          for (let i = 0; i < 6; i += 1) {
            stream += PRE_ID_TOKENS[Math.floor(rand() * PRE_ID_TOKENS.length)]
          }
          if (rand() < 0.75) {
            stream += rand() < 0.5 ? '\x1b]0;Freebuff: ship fix\x07' : '\x1b]2;Freebuff: ship\x1b\\'
            for (let i = 0; i < 14; i += 1) {
              stream += FREEBUFF_TOKENS[Math.floor(rand() * FREEBUFF_TOKENS.length)]
            }
          } else {
            for (let i = 0; i < 10; i += 1) {
              stream += PRE_ID_TOKENS[Math.floor(rand() * PRE_ID_TOKENS.length)]
            }
          }
        } else {
          for (let i = 0; i < 14; i += 1) {
            stream += FREEBUFF_TOKENS[Math.floor(rand() * FREEBUFF_TOKENS.length)]
          }
        }

        const legacy = new LegacyFreebuffScreenStatusTracker(startIdentified)
        const current = new FreebuffScreenStatusTracker(startIdentified)
        let tail = ''
        let step = 0
        for (const raw of randomSplit(rand, stream)) {
          for (const chunk of splitFreebuffScreenUpdates(raw, tail)) {
            tail = advancePartialEscapeTail(tail, chunk)
            step += 1
            const screen = step % 3 === 0 ? DONE_SCREEN : WORKING_SCREEN
            expect(current.observe(chunk, () => screen)).toEqual(
              legacy.observe(chunk, () => screen)
            )
          }
        }
      }
    }
  })

  it('matches LegacyFreebuffScreenStatusTracker with emulator screenState even when sync frames precede Freebuff title', () => {
    const rand = mulberry32(0x53428_12)
    for (let trial = 0; trial < 50; trial += 1) {
      let stream = ''
      for (let i = 0; i < 16; i += 1) {
        const pool = rand() < 0.35 ? PRE_ID_TOKENS : FREEBUFF_TOKENS
        stream += pool[Math.floor(rand() * pool.length)]
      }
      const legacy = new LegacyFreebuffScreenStatusTracker(false)
      const current = new FreebuffScreenStatusTracker(false)
      let tail = ''
      let insideFrame = false
      let step = 0
      for (const raw of randomSplit(rand, stream)) {
        for (const chunk of splitFreebuffScreenUpdates(raw, tail)) {
          const frameInput = tail + chunk
          // oxlint-disable-next-line no-control-regex -- Terminal protocol delimiters contain ESC and BEL.
          for (const match of frameInput.matchAll(/\x1b\[\?2026([hl])/g)) {
            insideFrame = match[1] === 'h'
          }
          tail = advancePartialEscapeTail(tail, chunk)
          step += 1
          const screen = step % 3 === 0 ? DONE_SCREEN : WORKING_SCREEN
          expect(
            current.observe(chunk, () => screen, {
              screenState: { insideFrame, hasPartialEscapeTail: tail.length > 0 }
            })
          ).toEqual(legacy.observe(chunk, () => screen))
        }
      }
    }
  })
})
