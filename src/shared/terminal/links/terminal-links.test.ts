import { Terminal } from '@xterm/headless'
import { describe, expect, it } from 'vitest'
import { findTerminalFileLinksAtBufferPosition } from './terminal-link-buffer-hit-testing'
import { classifyTerminalOscLinkTarget } from './terminal-osc-link-target'
import {
  extractTerminalFileLinkReadings,
  extractTerminalFileLinks,
  isPathInsideWorktree,
  toWorktreeRelativePath
} from './terminal-links'
import { allReadings, readingsAt } from './terminal-file-link-readings.test-support'

describe('terminal path helpers', () => {
  it.each(['。', '，', '！', '：'])(
    'offers both the prose boundary and a literal final mark %s in a file URI',
    (mark) => {
      expect(
        allReadings(`請開啟 file:///demo/report.md${mark}`).map(({ displayText, pathText }) => [
          displayText,
          pathText
        ])
      ).toEqual([
        ['file:///demo/report.md', '/demo/report.md'],
        [`file:///demo/report.md${mark}`, `/demo/report.md${mark}`]
      ])
    }
  )

  it.each([
    [
      'file:///demo/report.md，請查看',
      [
        ['/demo/report.md，請查看', null],
        ['/demo/report.md', null]
      ]
    ],
    [
      '(file:///demo/report.md:12)，請查看',
      [
        ['/demo/report.md:12)，請查看', null],
        ['/demo/report.md', 12]
      ]
    ],
    [
      'file:///demo/第一章：簡介（上）.md。',
      [
        ['/demo/第一章：簡介（上）.md', null],
        ['/demo/第一章：簡介（上）.md。', null],
        ['/demo/第一章', null]
      ]
    ],
    [
      'file:///demo/報告（上）',
      [
        ['/demo/報告（上', null],
        ['/demo/報告（上）', null],
        ['/demo/報告', null]
      ]
    ],
    ['file:///demo/report.md#L12，', [['/demo/report.md', 12]]],
    ['file:///demo/report.md#L12，請查看。', [['/demo/report.md', 12]]],
    ['file:///demo/report.md#第一章（上）', [['/demo/report.md', null]]],
    [
      `file:///demo/a${'，b'.repeat(900)}`,
      [
        [`/demo/a${'，b'.repeat(900)}`, null],
        ['/demo/a', null]
      ]
    ]
  ])('reads a file URI with prose marks inside it: %s', (text, readings) => {
    expect(allReadings(text).map(({ pathText, line }) => [pathText, line])).toEqual(readings)
  })

  it('keeps the whole Node stack frame location across punctuation in a folder name', () => {
    const text = '    at run (/work/R&D/start.cjs:2:9)'.padEnd(80)
    expect(readingsAt(text, text.indexOf('&'))).toEqual([
      { pathText: '/work/R&D/start.cjs', line: 2, column: 9 }
    ])
    const callback = '    at /shop/Online Store/routes/[id]/price.cjs:3:27'.padEnd(80)
    expect(readingsAt(callback, callback.indexOf('price.cjs'))).toContainEqual({
      pathText: '/shop/Online Store/routes/[id]/price.cjs',
      line: 3,
      column: 27
    })
    const marked = '    at / work/Some[link](foo.cjs)/a.cjs:3:27'
    expect(readingsAt(marked, marked.indexOf('['))).toContainEqual({
      pathText: '/ work/Some[link](foo.cjs)/a.cjs',
      line: 3,
      column: 27
    })
    const windows = '    at async D:\\R&D\\price.cjs:3:27'
    expect(readingsAt(windows, windows.indexOf('&'), true)).toEqual([
      { pathText: 'D:\\R&D\\price.cjs', line: 3, column: 27 }
    ])
    const literal = '    at run (/work/R&D/a?b.cjs:2:9)'
    expect(readingsAt(literal, literal.indexOf('?'))).toEqual([
      { pathText: '/work/R&D/a?b.cjs', line: 2, column: 9 }
    ])
  })

  it('keeps the path before the line and column of a compiler diagnostic', () => {
    const text = "src/R&D/cost.c:3:18: error: expected expression before ';' token"
    expect(readingsAt(text, text.indexOf('&'))).toEqual([
      { pathText: 'src/R&D/cost.c', line: 3, column: 18 }
    ])
    const literal = 'src/R?&D/cost.c:3:18: warning: missing return'
    expect(readingsAt(literal, literal.indexOf('?'))).toEqual([
      { pathText: 'src/R?&D/cost.c', line: 3, column: 18 }
    ])
    const shell = 'src/run.sh&build/test.c:3:18'
    expect(readingsAt(shell, shell.indexOf('&'))).toEqual([])
  })

  it('links a spaced Markdown file destination after an image label and keeps later offsets', () => {
    const text =
      '[![Preview](https://example.com/preview.png)](<file:///tmp/team notes.md>) ./other.ts'
    expect(extractTerminalFileLinks(text)).toEqual([
      {
        pathText: '/tmp/team notes.md',
        displayText: 'file:///tmp/team notes.md',
        line: null,
        column: null,
        startIndex: 47,
        endIndex: 72
      },
      {
        pathText: './other.ts',
        displayText: './other.ts',
        line: null,
        column: null,
        startIndex: 75,
        endIndex: 85
      }
    ])
  })

  it('reads the padded line in a Python configparser error', () => {
    const text =
      "configparser.DuplicateOptionError: While reading from 'settings.ini' [line  3]: option 'port' in section 'server' already exists"
    expect(readingsAt(text, text.indexOf('settings.ini'))).toEqual([
      { pathText: 'settings.ini', line: 3, column: null }
    ])
  })

  it('reads the line in a Python syntax error printed on one line', () => {
    const text = 'Sorry: IndentationError: unexpected indent (app.py, line 2)'
    expect(readingsAt(text, text.indexOf('app.py'))).toEqual([
      { pathText: 'app.py', line: 2, column: null }
    ])
    expect(extractTerminalFileLinks('see (notes.txt, line 2)')).toMatchObject([{ line: null }])
  })

  it('reads the line Robot Framework prints after a quoted path', () => {
    const text =
      "[ ERROR ] Error in file '/home/dev/tests/login.robot' on line 3: Non-existing setting 'Suit Setup'."
    expect(extractTerminalFileLinks(text)).toMatchObject([
      { pathText: '/home/dev/tests/login.robot', line: 3, column: null }
    ])
    expect(extractTerminalFileLinks("see 'config.json' on line 42 of server.ts")).toMatchObject([
      { pathText: 'config.json', line: null },
      { pathText: 'server.ts', line: null }
    ])
  })

  it('opens a pip requirement error at the line before the path', () => {
    expect(extractTerminalFileLinks('    ^ (from line 3 of requirements.txt)')).toMatchObject([
      { pathText: 'requirements.txt', line: 3, column: null }
    ])
  })

  it('opens a Git config error at the line printed before the path', () => {
    expect(extractTerminalFileLinks('fatal: bad config line 4 in file .git/config')).toMatchObject([
      { pathText: '.git/config', line: 4, column: null }
    ])
    expect(
      extractTerminalFileLinks('fatal: bad config line 4 in file src/foo.ts(9):')
    ).toMatchObject([{ pathText: 'src/foo.ts', line: 9, column: null }])
  })

  it.each([
    ['Parse error near line 2 of query.sql: no such table: missing', 'query.sql', 2],
    ['Runtime error near line 3 of ./query.sql: integer overflow', './query.sql', 3],
    ['Error near line 3 of query.sql: integer overflow', 'query.sql', 3],
    ['awk: syntax error at source line 3 source file src/report.awk', 'src/report.awk', 3],
    ['awk: syntax error at source line 3 in function foo source file ./f.awk', './f.awk', 3]
  ])('reads the line SQLite and macOS awk print before the path in %s', (text, pathText, line) => {
    expect(extractTerminalFileLinks(text)).toMatchObject([{ pathText, line, column: null }])
  })

  it('links a relative folder with a trailing separator, but no root, dots or folder with a line', () => {
    const paths = (text: string) => extractTerminalFileLinks(text).map(({ pathText }) => pathText)
    expect(paths('saved to temp/run/Screenshots/ and ./build/.')).toEqual([
      'temp/run/Screenshots/',
      './build/'
    ])
    expect(paths('out\\shots\\ ')).toEqual(['out\\shots\\'])
    expect(paths('a / b ~/ C:\\ ./ ../ a/../ ./:0 dir/:10 dir/#L10 make \\')).toEqual([])
    expect(paths('a/b/../../ missing\\..\\')).toEqual([])
    expect(extractTerminalFileLinks('dir/ line 12')).toMatchObject([
      { pathText: 'dir/', line: null }
    ])
    expect(extractTerminalFileLinks('File \\"C:\\\\x\\\\a.py\\", line 12')).toMatchObject([
      { line: 12 }
    ])
  })

  it('offers a relative folder with spaces whole, but guesses nothing in a list of paths', () => {
    const paths = (text: string) => allReadings(text).map(({ pathText }) => pathText)
    expect(paths('temp/My Folder/')).toEqual(['temp/My', 'Folder/', 'temp/My Folder/'])
    expect(paths('see: docs\\My Old Notes\\.')).toContain('docs\\My Old Notes\\')
    expect(paths('temp/My Folder/. a.md')).toEqual(
      expect.arrayContaining(['temp/My Folder/', 'temp/My Folder/. a.md'])
    )
    for (const list of [
      'src/ lib/ dist/',
      'bin/a lib/b/ c/',
      'src/*.a lib/',
      'bin/a@ lib/',
      'bin/a -o out/',
      'a/b */',
      'temp/My Folder/..'
    ]) {
      expect(paths(list).filter((path) => path.includes(' '))).toEqual([])
    }
    expect(readingsAt('temp/My Folder/ line 12', 8)).toContainEqual({
      pathText: 'temp/My Folder/',
      line: null,
      column: null
    })
  })

  it('offers a name with a part in parentheses whole, but guesses nothing for a remark', () => {
    const paths = (text: string) => allReadings(text).map(({ pathText }) => pathText)
    for (const path of [
      'C:\\Users\\dev\\Screenshot (12).png',
      'docs/report (final draft).pdf',
      '/srv/My App (old copy)/a.ts'
    ]) {
      expect(paths(path)).toContain(path)
    }
    for (const remark of ['/tmp/app.js (12 kB) /tmp/b (see c). Then', './a.go:12: (*T).Errorf']) {
      expect(paths(remark).filter((path) => path.includes(' '))).toEqual([])
    }
  })

  it('keeps a spaced file name before the line and optional column in grep output', () => {
    const text = 'docs/Release Notes.txt:3:Quickstart now works offline.'
    expect(readingsAt(text, text.indexOf('Notes'))).toContainEqual({
      pathText: 'docs/Release Notes.txt',
      line: 3,
      column: null
    })
    expect(readingsAt('Release Notes.txt:3:7:First start', 0)).toEqual([
      { pathText: 'Release Notes.txt', line: 3, column: 7 }
    ])
  })

  it('offers a grep context line of a file in the current directory next to the whole word', () => {
    expect(readingsAt('app.ts-1-const port = 3000', 0)).toEqual([
      { pathText: 'app.ts-1-const', line: null, column: null },
      { pathText: 'app.ts', line: 1, column: null }
    ])
    expect(extractTerminalFileLinks('app.ts-1-const port = 3000')).toMatchObject([
      { pathText: 'app.ts-1-const' }
    ])
  })

  it('fills a missing column only in Simplified Chinese PowerShell diagnostics', () => {
    const pathText = 'D:\\demo\\check.ps1'
    const links = (text: string) => extractTerminalFileLinks(text, true)
    expect(links(`所在位置 ${pathText}:3 字符: 5`)).toMatchObject([
      { pathText, line: 3, column: 5 }
    ])
    expect(links(`${pathText}:3 字符: 5`)).toMatchObject([{ pathText, line: 3, column: null }])
    expect(links(`所在位置 ${pathText}:3:7 字符: 5`)).toMatchObject([
      { pathText, line: 3, column: 7 }
    ])
  })

  it('reads the line in Simplified Chinese .NET Framework and PowerShell stack traces', () => {
    const locations = (text: string): string[] =>
      extractTerminalFileLinks(text, true).map((link) => `${link.pathText}|${link.line}`)
    expect(locations('   在 Orders.Load(String id) 位置 c:\\app\\Program.cs:行号 33')).toContain(
      'c:\\app\\Program.cs|33'
    )
    expect(locations('在 Copy-Build、C:\\app\\deploy.ps1 中: 第 27 行')).toContain(
      'C:\\app\\deploy.ps1|27'
    )
    expect(locations('在 C:\\app\\deploy.ps1 中: 第 3 章')).toContain('C:\\app\\deploy.ps1|null')
  })

  it('reads the line R prints after `#`, but not when letters follow it', () => {
    const locations = (text: string): string[] =>
      extractTerminalFileLinks(text).map((link) => `${link.pathText}:${link.line}`)
    expect(locations('2: check_rows(kept) at sales.R#72')).toEqual(['sales.R:72'])
    expect(locations('Error in f() (from R/sales.R#72) : boom')).toEqual(['R/sales.R:72'])
    expect(locations('see sales.R#4é')).toEqual([])
    expect(locations('see R/sales.R#4é and R/sales.R#4abc')).toEqual([
      'R/sales.R:null',
      'R/sales.R:null'
    ])
  })

  it('keeps UTC timestamps in paths before looking for a line and column', () => {
    const path = '/tmp/2026-12-28T10:30:45.123Z.json'
    const plain = 'logs/2026-12-28T10:30:45Z'
    expect(extractTerminalFileLinks(`${path}:8:2 ${plain} src/a.ts:30:45`)).toMatchObject([
      { displayText: `${path}:8:2`, pathText: path, line: 8, column: 2 },
      { displayText: plain, pathText: plain, line: null, column: null },
      { pathText: 'src/a.ts', line: 30, column: 45 }
    ])
  })

  it('keeps a `:12-20` range in the link, but not other text after the line number', () => {
    const links = (text: string) =>
      extractTerminalFileLinks(text).map((link) => [
        link.displayText,
        link.pathText,
        link.line,
        link.column
      ])
    expect(links('see src/a.ts:12-20, b.ts:12:5-18:10')).toEqual([
      ['src/a.ts:12-20', 'src/a.ts', 12, null],
      ['b.ts:12:5-18:10', 'b.ts', 12, 5]
    ])
    expect(links('file:///tmp/test.md:11-13 file:///tmp/2026-12-28T10:30:00-0500')).toEqual([
      ['file:///tmp/test.md:11-13', '/tmp/test.md', 11, null],
      ['file:///tmp/2026-12-28T10:30:00-0500', '/tmp/2026-12-28T10:30:00-0500', null, null]
    ])
    expect(
      links(
        'file:///tmp/2026-12-28T10:30:00.123-05:00 file:///tmp/2026-12-28T10:30:00.123+05:30 file:///tmp/2026-12-28T10:30:00.123456-05:30:12'
      )
    ).toEqual([
      [
        'file:///tmp/2026-12-28T10:30:00.123-05:00',
        '/tmp/2026-12-28T10:30:00.123-05:00',
        null,
        null
      ],
      [
        'file:///tmp/2026-12-28T10:30:00.123+05:30',
        '/tmp/2026-12-28T10:30:00.123+05:30',
        null,
        null
      ],
      [
        'file:///tmp/2026-12-28T10:30:00.123456-05:30:12',
        '/tmp/2026-12-28T10:30:00.123456-05:30',
        12,
        null
      ]
    ])
    expect(
      links(
        '/tmp/2026-12-28T10:30:00.123-05:00 /tmp/2026-12-28T10:30:00.123+05:30 /tmp/2026-12-28T10:30:00.123456-05:30:12'
      )
    ).toEqual([
      ['/tmp/2026-12-28T10:30:00.123-05:00', '/tmp/2026-12-28T10:30:00.123-05:00', null, null],
      ['/tmp/2026-12-28T10:30:00.123+05:30', '/tmp/2026-12-28T10:30:00.123+05:30', null, null],
      [
        '/tmp/2026-12-28T10:30:00.123456-05:30:12',
        '/tmp/2026-12-28T10:30:00.123456-05:30',
        12,
        null
      ]
    ])
    expect(readingsAt('src/my file.ts:12-20', 8)).toContainEqual({
      pathText: 'src/my file.ts',
      line: 12,
      column: null
    })
    expect(readingsAt('src/my file.ts:12:5-18:10', 8)).toContainEqual({
      pathText: 'src/my file.ts',
      line: 12,
      column: 5
    })
    expect(
      links('logs/app.log:2026-12-29 started, src/a.ts:12:5-18:10text src/a.ts:12-20.txt')
    ).toEqual([
      ['logs/app.log:2026', 'logs/app.log', 2026, null],
      ['src/a.ts:12:5', 'src/a.ts', 12, 5],
      ['src/a.ts:12', 'src/a.ts', 12, null]
    ])
  })

  it('offers both the escaped and the Windows folder reading of a Markdown destination', () => {
    expect(readingsAt(String.raw`[a](src\.config\#file.md)`, 6)).toEqual([
      { pathText: 'src.config', line: null, column: null },
      { pathText: String.raw`src\.config\#file.md`, line: null, column: null }
    ])
    expect(readingsAt(String.raw`[a](src\#x.md:12)`, 6)).toEqual([
      { pathText: 'src#x.md', line: 12, column: null },
      { pathText: String.raw`src\#x.md`, line: 12, column: null }
    ])
  })

  it('keeps a Windows route group and filename in one Markdown file link', () => {
    const text = String.raw`[page](C:\repo\app\(auth)\page.tsx)`
    expect(extractTerminalFileLinks(text, true)).toEqual([
      {
        pathText: String.raw`C:\repo\app\(auth)\page.tsx`,
        displayText: String.raw`C:\repo\app\(auth)\page.tsx`,
        line: null,
        column: null,
        startIndex: 7,
        endIndex: 34
      }
    ])
  })

  it('keeps worktree-relative paths for forward-slash Windows UNC paths', () => {
    expect(isPathInsideWorktree('//server/share/repo/src/file.ts', '\\\\server\\share\\repo')).toBe(
      true
    )
    expect(
      toWorktreeRelativePath('//server/share/repo/src/file.ts', '\\\\server\\share\\repo')
    ).toBe('src/file.ts')

    expect(isPathInsideWorktree('//server/share/repo/src/file.ts', '//Server/Share/Repo')).toBe(
      true
    )
    expect(toWorktreeRelativePath('//server/share/repo/src/file.ts', '//Server/Share/Repo')).toBe(
      'src/file.ts'
    )
  })

  it('reads a spaced git header name whole and never outside the repository', () => {
    const spaced = (lineText: string) =>
      extractTerminalFileLinkReadings(lineText)
        .repoRootGuesses.filter((link) => link.pathText.includes(' '))
        .map(({ pathText, startIndex, endIndex }) => [pathText, startIndex, endIndex])

    expect(spaced('+++ b/docs/Release Notes.md\t')).toEqual([['docs/Release Notes.md', 6, 27]])
    expect(spaced('rename to notes../v1..v2 log.md')).toEqual([['notes../v1..v2 log.md', 10, 31]])
    expect(spaced('diff --git a/my dir/a b.txt b/my dir/a b.txt')).toEqual([
      ['my dir/a b.txt', 13, 27],
      ['my dir/a b.txt', 30, 44]
    ])
    for (const lineText of [
      'diff --git a/old top.md b/new top.md',
      '+++ b/~/my file.md',
      '+++ b/docs/../../my file.md',
      String.raw`rename to C:..\my file.md`,
      'see +++ b/docs/Release Notes.md'
    ]) {
      expect(spaced(lineText)).toEqual([])
    }
  })

  describe('Unicode spellings of a worktree path', () => {
    const nfc = '/Users/\uD55C\uAE00/repo'
    const nfd = nfc.normalize('NFD')
    const fold = { foldUnicode: true }

    it('folds NFC and NFD spellings only when the host asks and keeps the real suffix', () => {
      const suffixNfc = '\uD55C\uAE00/a.ts'
      const suffixNfd = suffixNfc.normalize('NFD')
      expect(suffixNfd.length).toBe(suffixNfc.length + 4)
      for (const [file, root, suffix] of [
        [`${nfd}/${suffixNfd}`, nfc, suffixNfd],
        [`${nfc}/${suffixNfc}`, nfd, suffixNfc]
      ]) {
        expect(isPathInsideWorktree(file, root, fold)).toBe(true)
        expect(toWorktreeRelativePath(file, root, fold)).toBe(suffix)
        expect(isPathInsideWorktree(file, root)).toBe(false)
        expect(toWorktreeRelativePath(file, root, { foldUnicode: false })).toBeNull()
      }
    })
  })

  it.each([
    [
      '我更新了 package.json、tsconfig.json 和 README.md。',
      ['package.json', 'tsconfig.json', 'README.md']
    ],
    ['修改（.env）：见「設定.md」，或“config.yaml”', ['.env', '設定.md', 'config.yaml']],
    ['└─a.ts', ['a.ts']],
    ['notes.md:12:3个文件，共5', ['notes.md']],
    ['报告（终稿）.md', []],
    ['docker-entrypoint.s…', []]
  ])('ends a bare file name at prose punctuation: %s', (lineText, expected) => {
    expect(extractTerminalFileLinks(lineText).map((link) => link.pathText)).toEqual(expected)
  })

  it('reads no column from a grep match that starts with a number before prose punctuation', () => {
    expect(extractTerminalFileLinks('notes.md:12:3个文件，共5')).toMatchObject([
      { pathText: 'notes.md', line: 12, column: null }
    ])
  })

  it.each([
    ['src/a.cpp(12): error C2065: undeclared identifier', 3, 'src/a.cpp', 12, null],
    ['C:\\src\\Program.cs(12,25): error CS0103: no such name', 4, 'C:\\src\\Program.cs', 12, 25],
    ['src/a.cs(7): warning CS0168: unused', 3, 'src/a.cs', 7, null],
    ['C:\\My App\\src\\a.cs(5,2): warning CS0168', 4, 'C:\\My App\\src\\a.cs', 5, 2],
    ['位置 C:\\My App\\a.cs:行号 12', 7, 'C:\\My App\\a.cs', 12, null],
    ['see notes.txt (12)', 5, 'notes.txt', null, null],
    ['app/(shop)/page.tsx', 2, 'app/(shop)/page.tsx', null, null],
    ['foo.ts(12) bar', 2, 'foo.ts', null, null],
    ['src/a.cs(12,9007199254740993): x', 3, 'src/a.cs', 12, null],
    ['src/a.cs(9007199254740993): x', 3, 'src/a.cs(9007199254740993', null, null],
    ['/home/u/app/a.nim(12, 5) Error: undeclared identifier', 3, '/home/u/app/a.nim', 12, 5],
    ['/home/u/app/a.nim(3, 1) Hint: x is declared but not used', 3, '/home/u/app/a.nim', 3, 1],
    ['/home/u/app/a.pas(12,5) Error: Identifier not found', 3, '/home/u/app/a.pas', 12, 5],
    ['C:\\src\\Program.vb(12,5) : error BC30451: not declared', 4, 'C:\\src\\Program.vb', 12, 5],
    ['/home/u/main.bicep(12,5) : Error BCP057: not found', 3, '/home/u/main.bicep', 12, 5],
    ['Program.vb(3) : error BC30002: Type not defined', 2, 'Program.vb', 3, null],
    ['see math.ts(12, 5) for details', 5, 'math.ts', null, null],
    ['/home/u/app/src/A.hs:(12,5)-(14,9): error: [GHC-83865]', 3, '/home/u/app/src/A.hs', 12, 5],
    ['  f :: Int (bound at src/A.hs:(3,1)-(4,9))', 21, 'src/A.hs', 3, 1],
    ['see src/a.hs:(12,5) for details', 5, 'src/a.hs', null, null],
    ['src/main.js (3:7)', 2, 'src/main.js', 3, 8],
    ['[plugin babel] src/a.js (12:5): Unexpected token', 15, 'src/a.js', 12, 6],
    ['/home/u/src/a.js (12:0)', 3, '/home/u/src/a.js', 12, 1],
    // MSBuild's diagnostic origin may span a range; the link opens at its start.
    ['C:\\src\\Program.cs(12-14): warning CS0168: unused', 4, 'C:\\src\\Program.cs', 12, null],
    ['/home/u/src/Program.cs(12-14): warning CS0168', 3, '/home/u/src/Program.cs', 12, null],
    ['C:\\src\\Program.cs(12-14,5): error CS1002', 4, 'C:\\src\\Program.cs', 12, 5],
    ['/home/u/src/Program.cs(12-14,5): error CS1002', 3, '/home/u/src/Program.cs', 12, 5],
    ['C:\\src\\Program.cs(12,5-9): error CS1002', 4, 'C:\\src\\Program.cs', 12, 5],
    ['/home/u/src/Program.cs(12,5-9): error CS1002', 3, '/home/u/src/Program.cs', 12, 5],
    ['C:\\src\\Program.cs(12,5,12,9): error CS0103', 4, 'C:\\src\\Program.cs', 12, 5],
    ['/home/u/src/Program.cs(12,5,12,9): error CS0103', 3, '/home/u/src/Program.cs', 12, 5],
    ['see math.ts(12,5,12,9) for details', 5, 'math.ts', null, null],
    ['see a.js (12:x)', 5, 'a.js', null, null],
    ['  at file:///home/u/a.mjs?mtime=17:7:31', 5, '/home/u/a.mjs', 7, 31],
    ['    at read (file:///home/u/a.mjs#test:2:9)', 18, '/home/u/a.mjs', 2, 9],
    ['    at file:///home/u/a.mjs?v=1#test:4:1', 8, '/home/u/a.mjs', 4, 1]
  ])(
    'reads the line and column MSVC, dotnet, VB, Bicep, Nim, FreePascal, GHC, Rollup and Node print after %s',
    (lineText, column, pathText, line, lineColumn) => {
      const readings = readingsAt(lineText, column).filter((link) => link.pathText === pathText)
      expect(readings).toEqual([{ pathText, line, column: lineColumn }])
    }
  )

  it.each([
    [
      'SyntaxError: /home/u/app/src/a.js: /home/u/app/package.json: Expected double-quoted property name in JSON at position 122 (line 8 column 1)',
      40,
      '/home/u/app/package.json',
      8,
      1
    ],
    [
      "Failed to load '/home/u/app/pyproject.toml': Invalid statement (at line 9, column 1)",
      20,
      '/home/u/app/pyproject.toml',
      9,
      1
    ],
    [
      'package.json: Failed to json decode (Expecting value: line 8 column 1 (char 122))',
      3,
      'package.json',
      8,
      1
    ],
    [
      'Invalid TOML file /home/u/app/pyproject.toml: Empty key at line 9 col 0',
      20,
      '/home/u/app/pyproject.toml',
      9,
      1
    ],
    [
      'SyntaxError: /home/u/app/src/a.js: /home/u/app/package.json: Expected double-quoted property name in JSON at position 122 (line 8 column 1)',
      20,
      '/home/u/app/src/a.js',
      null,
      null
    ],
    [
      'SyntaxError: /home/u/app/src/a.js: package.json: Expected double-quoted property name in JSON at position 122 (line 8 column 1)',
      20,
      '/home/u/app/src/a.js',
      null,
      null
    ],
    ['see docs/a.md: the table (line 3, column 2)', 8, 'docs/a.md', null, null]
  ])(
    'reads the location a JSON or TOML parser prints for the file it names in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    '\\\\attacker.example\\share\\file.txt',
    '//attacker.example/share/file.txt',
    '\\\\?\\UNC\\attacker.example\\share\\file.txt',
    '\\\\?\\UNC\\\\attacker.example\\share\\file.txt',
    '\\\\?\\GLOBALROOT\\Device\\Mup\\attacker.example\\share\\file.txt',
    '\\\\?\\GLOBALROOT\\Device\\LanmanRedirector\\;Z:0\\attacker.example\\share\\file.txt',
    '\\\\.\\pipe\\foo',
    'file://attacker.example/share/file.txt',
    'file:////attacker.example/share/file.txt',
    'file:///%5C%5Cattacker.example%5Cshare%5Cfile.txt',
    'file:////?/GLOBALROOT/Device/Mup/attacker.example/share/file.txt',
    'file:////%3F/GLOBALROOT/Device/Mup/attacker.example/share/file.txt',
    'file:///%5C%5C%3F%5CGLOBALROOT%5CDevice%5CMup%5Cattacker.example%5Cshare%5Cfile.txt',
    'file:////./pipe/foo'
  ])('rejects external UNC OSC hyperlink %s when not matching allowedUncHost', (target) => {
    expect(
      classifyTerminalOscLinkTarget(target, {
        windowsPathsFirst: true,
        allowUncHost: false,
        allowedUncHost: 'fileserver'
      })
    ).toBeNull()
  })

  it.each([
    ['file://Dev-Mac.local/private/tmp/demo/a.txt', '/private/tmp/demo/a.txt', null],
    ['file://dev-mac.local/tmp/mod.py:12', '/tmp/mod.py', 12],
    ['file://Dev-Mac.local/C:/work/a.ts#L3', 'C:/work/a.ts', 3],
    ['file://Dev-Mac.local/tmp/a.log?time=12:34:56', '/tmp/a.log', null]
  ])('reads OSC file URL %s that names this machine as local', (target, filePath, line) => {
    expect(
      classifyTerminalOscLinkTarget(target, {
        windowsPathsFirst: false,
        allowUncHost: false,
        localHostname: 'Dev-Mac.local'
      })
    ).toEqual({ kind: 'file-url', target: { filePath, line, column: null } })
  })

  it.each([
    ['file://other-mac.local/tmp/a.txt', 'Dev-Mac.local'],
    ['file://dev-mac/tmp/a.txt', 'Dev-Mac.local'],
    ['file://Dev-Mac.local//attacker.example/share/a.txt', 'Dev-Mac.local'],
    ['file://Dev-Mac.local/tmp/a.txt', null]
  ])('keeps blocking OSC file URL %s with local hostname %s', (target, localHostname) => {
    expect(
      classifyTerminalOscLinkTarget(target, {
        windowsPathsFirst: false,
        allowUncHost: false,
        localHostname
      })
    ).toBeNull()
  })

  it.each([
    '\\\\fileserver\\share\\file.ts',
    'file://fileserver/share/file.ts',
    '\\\\wsl.localhost\\Ubuntu\\home\\dev\\file.ts',
    'file://wsl.localhost/Ubuntu/home/dev/file.ts'
  ])('allows workspace UNC and WSL OSC hyperlink %s', (target) => {
    expect(
      classifyTerminalOscLinkTarget(target, {
        windowsPathsFirst: true,
        allowUncHost: false,
        allowedUncHost: 'fileserver'
      })
    ).not.toBeNull()
  })

  it.each([
    [
      'Node frame',
      '    at read (\x1b]8;;file:///C:/work/a.mjs#L4C1\x07file:///C:/work/a.mjs#test:2:9\x1b]8;;\x07)'
    ],
    [
      'grep match',
      '\x1b]8;;file:///C:/work/alt.txt#L2C7\x07C:/work/docs/Release Notes.txt:3:8\x1b]8;;\x07:status'
    ],
    [
      'plain compiler location',
      '\x1b]8;;file:///C:/work/alt.c#L2C7\x07C:/work/src/long/path/RD/cost.c:3:18\x1b]8;;\x07: error: bad input'
    ],
    [
      'compiler location',
      '\x1b]8;;file:///C:/work/alt.c#L2C7\x07C:/work/src/long/path/R&D/cost.c:3:18\x1b]8;;\x07: error: bad input'
    ]
  ])('leaves a wrapped %s inside an OSC 8 link to the hyperlink target', async (_, frame) => {
    const terminal = new Terminal({ cols: 24, rows: 3, allowProposedApi: true })
    await new Promise<void>((resolve) => terminal.write(frame, resolve))
    const readings = findTerminalFileLinksAtBufferPosition(
      terminal.buffer.active,
      { x: 7, y: 2 },
      terminal.cols,
      true
    )
    terminal.dispose()
    expect(readings).toEqual({ links: [], guesses: [], repoRootGuesses: [] })
  })

  it('leaves the trailing prose mark of a file URI inside an OSC 8 link to the hyperlink target', async () => {
    const terminal = new Terminal({ cols: 40, rows: 2, allowProposedApi: true })
    await new Promise<void>((resolve) =>
      terminal.write(
        '\x1b]8;;file:///other/target.md\x07file:///demo/report.md。\x1b]8;;\x07',
        resolve
      )
    )
    const readings = findTerminalFileLinksAtBufferPosition(
      terminal.buffer.active,
      { x: 23, y: 1 },
      terminal.cols
    )
    terminal.dispose()
    expect(readings).toEqual({ links: [], guesses: [], repoRootGuesses: [] })
  })

  it.each([
    [['see src/components/Butt', `${' '.repeat(11)}on.tsx:2`, '     3  src/a.ts:4'], 2],
    [['→src/components/Butt', `${' '.repeat(11)}on.tsx:1`, '23', '4 errors'], 123],
    // xterm itself wrapped before `6  error`.
    [[`src/components/Button.tsx:${'0'.repeat(20)}126  error`], 126]
  ])('reads the line number of the path hard-wrapped as %j', async (rows, line) => {
    const terminal = new Terminal({ cols: 24, rows: 3, allowProposedApi: true })
    await new Promise<void>((resolve) => terminal.write(rows.join('\r\n'), resolve))
    const { links } = findTerminalFileLinksAtBufferPosition(
      terminal.buffer.active,
      { x: 2, y: 2 },
      terminal.cols
    )
    expect(links[0]).toMatchObject({ pathText: 'src/components/Button.tsx', line, column: null })
    terminal.dispose()
  })
})

describe('paths across full-width marks', () => {
  it.each([
    ['「/tmp/【共有】資料/a.md」を確認', '/tmp/【共有】資料/a.md'],
    ['docs/一覧（最新）.md:12を確認', 'docs/一覧（最新）.md'],
    ['/tmp/a【b　c d】.md', '/tmp/a【b　c d】.md']
  ])('offers the whole path in %s', (lineText, whole) => {
    expect(allReadings(lineText).map((reading) => reading.pathText)).toContain(whole)
  })

  it.each([
    ['（/tmp/a.txt）を確認：/tmp/b.txt', ['/tmp/a.txt', '/tmp/b.txt']],
    ['(/tmp/a【b】.md)【note】', ['/tmp/a', '/tmp/a【b】', '/tmp/a【b】.md']],
    ['/tmp/a【b　c) d】.md', ['/tmp/a']],
    ['/tmp/a　deploy@host:docs/a.ts', ['/tmp/a']],
    ['src/a.ts　src/b.ts', ['src/a.ts', 'src/b.ts']]
  ])('never crosses an unmatched bracket or a remote target in %s', (lineText, paths) => {
    expect(allReadings(lineText).map((reading) => reading.pathText)).toEqual(paths)
  })
})
