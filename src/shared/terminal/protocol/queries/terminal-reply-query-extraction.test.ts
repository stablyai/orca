import { describe, expect, it } from 'vitest'
import {
  extractCompleteRendererQueryData,
  extractHiddenStartupRendererQueryData
} from './terminal-reply-query-extraction'

const SEQUENCES = [
  '\x1b[c',
  '\x1b[0c',
  '\x1b[>c',
  '\x1b[\nc',
  '\x1b[5n',
  '\x1b[6n',
  '\x1b[>q',
  '\x1b[14t',
  '\x1b[16t',
  '\x1b[18t',
  '\x1b[?6n',
  '\x1b[>0q',
  '\x1b[?2026$p',
  '\x1b[2 q',
  '\x1b[38;5;1m',
  '\x1b[?25l',
  '\x1b[6\x18n',
  '\x1b[\x1a6n',
  '\x1b[',
  '\x1b]10;?\x07',
  '\x1b]10;?;?\x1b\\',
  '\x1b]11;?\x1b\\',
  '\x1b]11;rgb:0/0/0\x07',
  '\x1b]0;title\x07',
  '\x1b]12;?\x07',
  '\x1bM',
  'plain ✓ text'
]

function extractWithFullScan(data: string): string {
  const extracted = extractHiddenStartupRendererQueryData(data, '')
  return extracted.statelessQueryData + extracted.statefulQueryData + extracted.oscColorQueryData
}

describe('extractCompleteRendererQueryData', () => {
  it('keeps exactly what the full scan keeps from complete data', () => {
    for (const first of SEQUENCES) {
      for (const second of SEQUENCES) {
        for (const third of SEQUENCES) {
          const data = `${first}${second}x${third}`
          expect(extractCompleteRendererQueryData(data, Infinity), JSON.stringify(data)).toBe(
            extractWithFullScan(data)
          )
        }
      }
    }
  })

  it('stops at the char budget', () => {
    expect(extractCompleteRendererQueryData('\x1b[6n'.repeat(10_000), 10)).toBe(
      '\x1b[6n\x1b[6n\x1b['
    )
    expect(extractCompleteRendererQueryData('\x1b[6n', 0)).toBe('')
    // A program can wait on the device query for good, so cursor queries must not use up its place.
    expect(extractCompleteRendererQueryData(`${'\x1b[6n'.repeat(4)}\x1b[c`, 16)).toBe(
      '\x1b[c\x1b[6n\x1b[6n\x1b[6n\x1b'
    )
  })
})
