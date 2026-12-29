import { describe, expect, it } from 'vitest'
import {
  readTerminalBufferRangeText,
  recoverTruncatedOscLinkUri,
  resolveTerminalOscLinkText,
  type ReadableTerminalBuffer
} from './recover-truncated-osc-link'

/** Simulate a byte-level ANSI parser that treats UTF-8 byte 0x9C (8-bit C1 ST) as OSC terminator. */
function truncateAtUtf8Byte0x9C(uri: string): string {
  const bytes = new TextEncoder().encode(uri)
  const cut = bytes.indexOf(0x9c)
  expect(cut).toBeGreaterThan(-1)
  return new TextDecoder('utf-8').decode(bytes.subarray(0, cut))
}

function fakeWideCharBuffer(lines: string[], cols = 80, urlId?: number): ReadableTerminalBuffer {
  const rows = lines.map((line) => {
    const cells: { width: number; chars: string; urlId?: number }[] = []
    for (const char of line) {
      const isWide = (char.codePointAt(0) ?? 0) > 0xff
      cells.push({ width: isWide ? 2 : 1, chars: char, urlId })
      if (isWide) {
        cells.push({ width: 0, chars: '', urlId })
      }
    }
    // Pad remaining columns with empty cells (width 1, chars '') just like xterm's wrap-pad cells.
    while (cells.length < cols) {
      cells.push({ width: 1, chars: '' })
    }
    return {
      length: cells.length,
      getCell: (x: number) => {
        const cell = cells[x]
        return cell
          ? {
              getWidth: () => cell.width,
              getChars: () => cell.chars,
              ...(cell.urlId
                ? { hasExtendedAttrs: () => true, extended: { urlId: cell.urlId } }
                : {})
            }
          : undefined
      }
    }
  })
  return { getLine: (y: number) => rows[y] }
}

describe('recoverTruncatedOscLinkUri', () => {
  it('recovers UTF-8 0x9C truncated file URIs from visible filename, relative path, or full path', () => {
    const original = 'file:///workspace/demo/十一月demo-report.xlsx'
    const truncated = truncateAtUtf8Byte0x9C(original)
    expect(truncated).toBe('file:///workspace/demo/十一\uFFFD')

    expect(recoverTruncatedOscLinkUri(truncated, '十一月demo-report.xlsx')).toBe(original)
    expect(recoverTruncatedOscLinkUri(truncated, 'demo/十一月demo-report.xlsx')).toBe(original)
    expect(recoverTruncatedOscLinkUri(truncated, '/workspace/demo/十一月demo-report.xlsx')).toBe(
      original
    )
  })

  it('recovers when 0x9C is the third UTF-8 byte (果 E6 9E 9C) or on the first basename character', () => {
    const fruit = 'file:///workspace/demo/苹果-notes.md'
    expect(recoverTruncatedOscLinkUri(truncateAtUtf8Byte0x9C(fruit), '苹果-notes.md')).toBe(fruit)

    const leading = 'file:///workspace/demo/月report.xlsx'
    expect(recoverTruncatedOscLinkUri(truncateAtUtf8Byte0x9C(leading), '月report.xlsx')).toBe(
      leading
    )
    expect(recoverTruncatedOscLinkUri(truncateAtUtf8Byte0x9C(leading), 'demo/月report.xlsx')).toBe(
      leading
    )
    // Bare title without extension does not fabricate a filename when prefix ends at `/`.
    expect(recoverTruncatedOscLinkUri('file:///workspace/demo/\uFFFD', '月报')).toBe(
      'file:///workspace/demo/\uFFFD'
    )
  })

  it('normalizes Windows backslash separators and preserves URL-significant chars in file URIs', () => {
    const winTruncated = truncateAtUtf8Byte0x9C('file:///C:/work/demo/十一月\\sub\\report.xlsx')
    expect(
      recoverTruncatedOscLinkUri(winTruncated, 'C:\\work\\demo\\十一月\\sub\\report.xlsx')
    ).toBe('file:///C:/work/demo/十一月/sub/report.xlsx')
    expect(recoverTruncatedOscLinkUri(winTruncated, 'demo\\十一月\\sub\\report.xlsx')).toBe(
      'file:///C:/work/demo/十一月/sub/report.xlsx'
    )

    const encodedTruncated = truncateAtUtf8Byte0x9C('file:///workspace/my%20dir/十一月 #1.xlsx')
    expect(recoverTruncatedOscLinkUri(encodedTruncated, '/workspace/my dir/十一月 #1.xlsx')).toBe(
      'file:///workspace/my%20dir/十一月%20%231.xlsx'
    )
  })

  it('refuses recovery for non-0x9C text, parent traversal, non-file schemes, and control/bidi chars', () => {
    const truncated = truncateAtUtf8Byte0x9C('file:///workspace/demo/十一月.xlsx')
    expect(recoverTruncatedOscLinkUri(truncated, '十一来.xlsx')).toBe(truncated)
    expect(recoverTruncatedOscLinkUri(truncated, '十一月/../../etc/passwd')).toBe(truncated)
    expect(recoverTruncatedOscLinkUri(truncated, '十一月\nbad.xlsx')).toBe(truncated)
    expect(recoverTruncatedOscLinkUri(truncated, '十一月\u009bbad.xlsx')).toBe(truncated)
    expect(recoverTruncatedOscLinkUri(truncated, '十一月\u202ebad.xlsx')).toBe(truncated)

    const httpTruncated = 'https://example.com/十一\uFFFD'
    expect(recoverTruncatedOscLinkUri(httpTruncated, '十一月')).toBe(httpTruncated)
  })

  it('reads wrapped wide-character xterm rows without injecting wrap-pad spaces at the right margin', () => {
    // 5-column terminal: `十一` uses 4 cells + 1 empty wrap-pad cell before `月` wraps to row 2.
    const buffer = fakeWideCharBuffer(['十一', '月demo-report.xlsx'], 5)
    const range = { start: { x: 1, y: 1 }, end: { x: 18, y: 2 } }
    expect(readTerminalBufferRangeText(buffer, range)).toBe('十一月demo-report.xlsx')

    const original = 'file:///workspace/demo/十一月demo-report.xlsx'
    expect(resolveTerminalOscLinkText(truncateAtUtf8Byte0x9C(original), buffer, range)).toBe(
      original
    )
  })

  it('refuses recovery on partial rows of a hard-wrapped link sharing urlId across adjacent rows', () => {
    const truncated = truncateAtUtf8Byte0x9C('file:///workspace/demo/十一月demo-report.xlsx')
    // Boxed TUI hard-wrap short of the right margin sharing urlId=9 across rows 1 and 2.
    const hardWrapped = fakeWideCharBuffer(['十一月demo-rep', 'ort.xlsx'], 80, 9)
    expect(
      resolveTerminalOscLinkText(truncated, hardWrapped, {
        start: { x: 1, y: 1 },
        end: { x: 14, y: 1 }
      })
    ).toBe(truncated)
    expect(
      resolveTerminalOscLinkText(truncated, hardWrapped, {
        start: { x: 1, y: 2 },
        end: { x: 8, y: 2 }
      })
    ).toBe(truncated)
  })
})
