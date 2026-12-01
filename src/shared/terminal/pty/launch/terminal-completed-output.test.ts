import { describe, expect, it } from 'vitest'
import {
  COMPLETED_OUTPUT_BYTE_BUDGET,
  fitCompletedOutput,
  jsonEscapedUtf8ByteLength
} from './terminal-completed-output'

describe('fitCompletedOutput', () => {
  it('fits the JSON payload under the phone budget and keeps the newest text', async () => {
    const row = (index: number) => `\x1b[31mline ${index} ${'é'.repeat(400)}\x1b[0m\r\n`
    const screen = (scrollbackRows: number) => ({
      data: Array.from({ length: scrollbackRows + 24 }, (_, index) => row(index)).join(''),
      cols: 120,
      rows: 24
    })
    const output = await fitCompletedOutput(screen)
    expect(output).not.toBeNull()
    expect(Buffer.byteLength(JSON.stringify(output))).toBeLessThanOrEqual(
      COMPLETED_OUTPUT_BYTE_BUDGET
    )
    expect(output?.truncated).toBe(true)
    expect(output?.data).toContain('line ')
  })

  it('never empties a screen that has text, even when its viewport alone is too big', async () => {
    const huge = `\x1b[1m${'x'.repeat(COMPLETED_OUTPUT_BYTE_BUDGET * 2)}\x1b[0mend`
    const output = await fitCompletedOutput(() => ({ data: huge, cols: 80, rows: 24 }))
    expect(output?.data.endsWith('end')).toBe(true)
    expect(output?.truncated).toBe(true)
    expect(jsonEscapedUtf8ByteLength(output?.data ?? '')).toBeLessThanOrEqual(
      COMPLETED_OUTPUT_BYTE_BUDGET
    )
  })

  it('counts JSON escapes without building the escaped copy', () => {
    for (const text of ['plain', 'a"b\\c', '\x1b[0m\n\t', 'é😀']) {
      expect(jsonEscapedUtf8ByteLength(text)).toBe(Buffer.byteLength(JSON.stringify(text)))
    }
  })
})
