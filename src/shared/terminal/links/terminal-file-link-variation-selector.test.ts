import { describe, expect, it } from 'vitest'
import { extractTerminalFileLinks, resolveTerminalFileLink } from './terminal-links'

describe('terminal file links after an icon variation selector', () => {
  it.each([
    ['Crush inline-code padding', '\u00a0\uFE0E/abs/path/example.js\u00a0\uFE0E'],
    ['an emoji icon selector', '\u25B6\uFE0F/abs/path/example.js']
  ])('keeps a path absolute after %s', (_label, line) => {
    const links = extractTerminalFileLinks(line)
    expect(links.map((link) => link.pathText)).toEqual(['/abs/path/example.js'])
    const link = links[0]
    if (!link) {
      throw new Error('expected a file link')
    }
    expect(resolveTerminalFileLink(link, '/path/to/workspace')).toMatchObject({
      absolutePath: '/abs/path/example.js'
    })
  })
})
