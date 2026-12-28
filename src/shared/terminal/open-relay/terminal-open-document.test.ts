import { describe, expect, it } from 'vitest'
import { terminalOpenDocumentKind, terminalOpenDocumentPaths } from './terminal-open-document'

describe('terminalOpenDocumentPaths', () => {
  it('keeps the files macOS open shows and drops options, option values, app arguments and web URLs', () => {
    expect(
      terminalOpenDocumentPaths('open', [
        '-a',
        'Preview.app',
        '-R',
        'shot.png',
        'file:///Users/me/My%20Doc.pdf',
        'http://localhost:3000/',
        'https://example.com/a.png',
        'file://otherhost/share/x.png',
        '--',
        '-dash.html',
        '--args',
        'ignored.mp4'
      ])
    ).toEqual(['shot.png', '/Users/me/My Doc.pdf', '-dash.html'])
    expect(terminalOpenDocumentPaths('open', ['--args', 'a.png'])).toEqual([])
    expect(
      terminalOpenDocumentPaths('open', [
        '-i',
        'in.html',
        '-o',
        'out.html',
        '--arch',
        'arm64',
        '-s',
        '14.0',
        'shot.png'
      ])
    ).toEqual(['shot.png'])
  })

  it('reads xdg-open as one target and ignores its option-only calls', () => {
    expect(terminalOpenDocumentPaths('xdg-open', ['./out/report.html'])).toEqual([
      './out/report.html'
    ])
    expect(terminalOpenDocumentPaths('xdg-open', ['--version'])).toEqual([])
    expect(terminalOpenDocumentPaths('xdg-open', ['http://127.0.0.1:8080/'])).toEqual([])
  })
})

describe('terminalOpenDocumentKind', () => {
  it('maps the types the phone draws natively and leaves text and code on the host', () => {
    const kinds = Object.fromEntries(
      [
        'a.PNG',
        'b.jpeg',
        'c.svg',
        'd.pdf',
        'e.htm',
        'f.mp4',
        'g.mov',
        'h.mp3',
        'i.ts',
        'j.md',
        'k.txt',
        '.png',
        'noext'
      ].map((name) => [name, terminalOpenDocumentKind(name)])
    )
    expect(kinds).toEqual({
      'a.PNG': 'image',
      'b.jpeg': 'image',
      'c.svg': 'svg',
      'd.pdf': 'pdf',
      'e.htm': 'html',
      'f.mp4': 'video',
      'g.mov': 'video',
      'h.mp3': 'audio',
      'i.ts': null,
      'j.md': null,
      'k.txt': null,
      '.png': null,
      noext: null
    })
  })
})
