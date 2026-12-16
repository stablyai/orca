import { describe, expect, it } from 'vitest'
import { resolveTerminalFileUrlTarget } from './terminal-file-url-target'

describe('resolveTerminalFileUrlTarget line ranges', () => {
  it.each([
    ['file:///tmp/a.ts:12-18', '/tmp/a.ts', 12],
    ['file:///D:/tmp/test.md#L11-L13', 'D:/tmp/test.md', 11],
    ['file:///D:/tmp/test.md#L11-13', 'D:/tmp/test.md', 11],
    ['file:///D:/tmp/test.md:10#L11-L13', 'D:/tmp/test.md', 11]
  ])('uses the starting line from %s', (target, filePath, line) => {
    const resolved = resolveTerminalFileUrlTarget(new URL(target), { allowUncHost: false })
    expect(resolved).toMatchObject({ filePath, line, column: null })
  })

  it('keeps a range with a non-positive start in the file path', () => {
    expect(
      resolveTerminalFileUrlTarget(new URL('file:///tmp/app.ts:0-5'), { allowUncHost: false })
    ).toEqual({ filePath: '/tmp/app.ts:0-5', line: null, column: null })
  })
})
