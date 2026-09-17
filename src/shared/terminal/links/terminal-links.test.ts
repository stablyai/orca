import { describe, expect, it } from 'vitest'
import { Terminal } from '@xterm/headless'
import {
  TERMINAL_FILE_LINK_TAP_CONFORMANCE_CASES,
  columnForTerminalFileLinkTap
} from './terminal-file-link-conformance'
import { classifyTerminalOscLinkTarget } from './terminal-osc-link-target'
import { findTerminalFileLinksAtBufferPosition } from './terminal-link-buffer-hit-testing'
import {
  extractTerminalFileLinkReadings,
  extractTerminalFileLinks,
  isPathInsideWorktree,
  resolveTerminalFileLink,
  toWorktreeRelativePath
} from './terminal-links'
import { allReadings, readingsAt } from './terminal-file-link-readings.test-support'

function pathTexts(lineText: string): string[] {
  return allReadings(lineText).map((link) => link.pathText)
}

describe('terminal path helpers', () => {
  describe('shared terminal file-link tap conformance', () => {
    // Desktop offers every reading at the tap and lets the host's existence check choose.
    it.each(TERMINAL_FILE_LINK_TAP_CONFORMANCE_CASES)('$name', (testCase) => {
      const { lineText, windowsHost } = testCase
      const readings = readingsAt(lineText, columnForTerminalFileLinkTap(testCase), windowsHost)
      if (testCase.expected) {
        expect(readings).toContainEqual(testCase.expected)
      } else {
        expect(readings).toEqual([])
      }
    })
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

  it.each([
    ['\\\\wsl$\\Ubuntu\\home\\u\\a.ts:12', '\\\\wsl$\\Ubuntu\\home\\u\\a.ts', 12, null],
    ['at //fileserver/C$/a.ts:7:3', '//fileserver/C$/a.ts', 7, 3]
  ])('reads a UNC host or share ending in $ as one Windows path: %s', (text, path, line, col) => {
    expect(
      extractTerminalFileLinks(text, true).map(({ pathText, line, column }) => [
        pathText,
        line,
        column
      ])
    ).toEqual([[path, line, col]])
  })

  it('still cuts a UNC share name at a $ that does not end it', () => {
    expect(
      extractTerminalFileLinks('\\\\srv\\C$Users\\a.ts', true).map(({ pathText }) => pathText)
    ).toEqual(['\\\\srv\\C', 'Users\\a.ts'])
  })

  it('keeps files of a workspace at a drive or filesystem root inside it', () => {
    for (const [file, root, relative] of [
      ['D:\\notes\\a.md', 'D:\\', 'notes/a.md'],
      ['d:/notes/a.md', 'D:', 'notes/a.md'],
      ['/etc/hosts', '/', 'etc/hosts']
    ]) {
      expect(isPathInsideWorktree(file, root)).toBe(true)
      expect(toWorktreeRelativePath(file, root)).toBe(relative)
    }
    expect(isPathInsideWorktree('E:\\notes\\a.md', 'D:\\')).toBe(false)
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

  describe('extractTerminalFileLinks bare-filename tokens', () => {
    it('does not treat regular URL hosts as local file paths', () => {
      expect(
        extractTerminalFileLinks(
          'PR opened: https://github.com/stablyai/orca-marketing-website/pull/82'
        )
      ).toEqual([])
    })

    it('does not double-link bare tokens that are part of an already-matched path', () => {
      const paths = pathTexts('./src/file.ts is the entry point')
      expect(paths).toContain('./src/file.ts')
      expect(paths).not.toContain('file.ts')
    })

    it('links a grep location whose match text starts with an already-matched path', () => {
      expect(pathTexts('notes.txt:3:/usr/local/bin/tool.ts:4 /usr/lib/a.ts:9:x')).toEqual([
        'notes.txt',
        '/usr/local/bin/tool.ts',
        '/usr/lib/a.ts'
      ])
    })

    it('links compiler and test-runner locations that end in a colon', () => {
      const location = (lineText: string) =>
        extractTerminalFileLinks(lineText).map(({ pathText, line, column, displayText }) => ({
          pathText,
          line,
          column,
          displayText
        }))
      expect(location('    main_test.go:15: expected 1, got 2')).toEqual([
        { pathText: 'main_test.go', line: 15, column: null, displayText: 'main_test.go:15' }
      ])
      expect(location('foo.c:10:5: error: expected ;')).toEqual([
        { pathText: 'foo.c', line: 10, column: 5, displayText: 'foo.c:10:5' }
      ])
      expect(location('Makefile:12: *** missing separator.  Stop.')).toEqual([
        { pathText: 'Makefile', line: 12, column: null, displayText: 'Makefile:12' }
      ])
      expect(location('makefile:2: *** missing separator.  Stop.')).toEqual([
        { pathText: 'makefile', line: 2, column: null, displayText: 'makefile:2' }
      ])
      expect(location('GNUmakefile:2: *** missing separator.  Stop.')).toEqual([
        { pathText: 'GNUmakefile', line: 2, column: null, displayText: 'GNUmakefile:2' }
      ])
      expect(location('Containerfile:7 DL3008 warning: Pin versions in apt get install')).toEqual([
        { pathText: 'Containerfile', line: 7, column: null, displayText: 'Containerfile:7' }
      ])
      expect(location('——▶ justfile:3:7')).toEqual([
        { pathText: 'justfile', line: 3, column: 7, displayText: 'justfile:3:7' }
      ])
      expect(location('pkg/mod.py:1:0: C0114: Missing module docstring')).toEqual([
        { pathText: 'pkg/mod.py', line: 1, column: null, displayText: 'pkg/mod.py:1:0' }
      ])
      expect(location('src/a.ts:0:0: Parsing error')).toEqual([
        { pathText: 'src/a.ts', line: null, column: null, displayText: 'src/a.ts:0:0' }
      ])
    })
  })

  it('hit-tests the location but not the match text in root-level grep output', async () => {
    const terminal = new Terminal({ cols: 80, rows: 2, allowProposedApi: true })
    try {
      await new Promise<void>((resolve) => terminal.write('notes.txt:3:needle', resolve))
      const linksAt = (x: number) =>
        findTerminalFileLinksAtBufferPosition(terminal.buffer.active, { x, y: 1 }, terminal.cols)
      expect(linksAt(11).links).toMatchObject([
        { pathText: 'notes.txt', line: 3, column: null, displayText: 'notes.txt:3' }
      ])
      expect(linksAt(12)).toEqual({ links: [], guesses: [], repoRootGuesses: [] })
      expect(linksAt(13)).toEqual({ links: [], guesses: [], repoRootGuesses: [] })
    } finally {
      terminal.dispose()
    }
  })

  it('reads the line from Python traceback frames', () => {
    expect(readingsAt('  File "/home/u/app/main.py", line 42, in <module>', 12)).toEqual([
      { pathText: '/home/u/app/main.py', line: 42, column: null }
    ])
    expect(readingsAt('  File "main.py", line 7, in run', 9)).toEqual([
      { pathText: 'main.py', line: 7, column: null }
    ])
    expect(
      readingsAt('  File "/home/u/my project/main.py", line 42, in <module>', 20)
    ).toContainEqual({ pathText: '/home/u/my project/main.py', line: 42, column: null })
    expect(
      readingsAt('  File "C:\\Program Files\\Python311\\Lib\\json\\decoder.py", line 337', 12)
    ).toContainEqual({
      pathText: 'C:\\Program Files\\Python311\\Lib\\json\\decoder.py',
      line: 337,
      column: null
    })
    expect(readingsAt('see "src/a.py" for details', 7)).toEqual([
      { pathText: 'src/a.py', line: null, column: null }
    ])
  })

  it('reads the line from Gradle script failure locations', () => {
    expect(readingsAt("Build file '/home/u/app/build.gradle' line: 6", 20)).toEqual([
      { pathText: '/home/u/app/build.gradle', line: 6, column: null }
    ])
    expect(readingsAt("Settings file 'C:\\src\\app\\settings.gradle' line: 2", 20)).toEqual([
      { pathText: 'C:\\src\\app\\settings.gradle', line: 2, column: null }
    ])
    expect(readingsAt("Build file '/home/u/my app/build.gradle' line: 6", 20)).toContainEqual({
      pathText: '/home/u/my app/build.gradle',
      line: 6,
      column: null
    })
  })

  it('reads the line from .NET stack frames and Maven compiler errors', () => {
    expect(readingsAt('   at App.Main() in C:\\src\\App\\Program.cs:line 12', 30)).toEqual([
      { pathText: 'C:\\src\\App\\Program.cs', line: 12, column: null },
      { pathText: 'C:\\src\\App\\Program.cs:line 12', line: null, column: null }
    ])
    // Why: spaced-path growth swallows `:line`, so that reading must drop it to name the file.
    expect(readingsAt('   at App.Main() in /home/u/my app/Program.cs:line 12', 22)).toContainEqual({
      pathText: '/home/u/my app/Program.cs',
      line: 12,
      column: null
    })
    expect(readingsAt('[ERROR] /home/u/app/Foo.java:[12,5] cannot find symbol', 20)).toEqual([
      { pathText: '/home/u/app/Foo.java', line: 12, column: 5 }
    ])
  })

  it.each([
    ['ERROR in ./src/index.js 3:0-24', 10, './src/index.js', 3],
    ['WARNING in ./src/a.ts 12:5-14:2', 12, './src/a.ts', 12],
    [' @ ./src/index.js 1:0-21', 4, './src/index.js', 1],
    ['saved ./out/a.json 12:30:01', 8, './out/a.json', null]
  ])('reads the line webpack prints after %s', (lineText, column, pathText, line) => {
    expect(readingsAt(lineText, column)).toContainEqual({ pathText, line, column: null })
  })

  it.each([
    ['Error: File: test.m Line: 3 Column: 5', 16, 'test.m', 3, 5],
    ['Error: File: /home/u/proj/run.m Line: 12 Column: 7', 18, '/home/u/proj/run.m', 12, 7],
    ['Error: File: C:\\My Docs\\run.m Line: 3 Column: 5', 20, 'C:\\My Docs\\run.m', 3, 5],
    ['see test.m Line: 3 in the file', 5, 'test.m', null, null]
  ])(
    'reads the line and column MATLAB prints after %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    ['src/Check.agda:12.5-10: Not in scope', 8, 'src/Check.agda', 12, 5],
    ['/home/u/app/Main.agda:3.1-4.7: error', 12, '/home/u/app/Main.agda', 3, 1],
    ['C:\\src\\Main.agda:7.2', 8, 'C:\\src\\Main.agda', 7, 2],
    ['src/check.agda:12,5-10: Not in scope', 8, 'src/check.agda', 12, 5],
    ['src/Check.lagda.md:12.5-10: error', 8, 'src/Check.lagda.md', 12, 5],
    ['see a.ts:12,15 lines', 5, 'a.ts', 12, null]
  ])(
    'reads the column Agda prints after the line in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    ['src/main.vala:12.5-12.9: error: bad', 3, 'src/main.vala', 12, 5],
    ['C:\\src\\Main.vala:3.2-3.5: error', 5, 'C:\\src\\Main.vala', 3, 2],
    ['src/parser.y:12.5-14: error: unexpected', 3, 'src/parser.y', 12, 5],
    ['/home/u/app/grammar.yy:3.1-4.9: error', 10, '/home/u/app/grammar.yy', 3, 1],
    ['src/main.sml:3.5-3.10 Error: unbound variable', 3, 'src/main.sml', 3, 5],
    ['/home/u/app/Main.fun:12.7 Error: syntax error', 12, '/home/u/app/Main.fun', 12, 7],
    ['see src/a.ts:12.5 here', 5, 'src/a.ts', 12, null],
    ['src/main.vala:12,15: error', 3, 'src/main.vala', 12, null],
    ['src/parser.y:12,15: error', 3, 'src/parser.y', 12, null]
  ])(
    'reads the column Vala, Bison and SML/NJ print after the line in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    ['  src/a.scss 12:3  root stylesheet', 3, 'src/a.scss', 12, 3],
    ['  src/a.sass 7:1  root stylesheet', 3, 'src/a.sass', 7, 1],
    ['  src/a.ts 12:3  elsewhere', 3, 'src/a.ts', 12, null],
    ['src/a.scss 12:3  root stylesheet'.padEnd(100), 3, 'src/a.scss', 12, 3],
    ['ERROR in ./src/a.css 12:5'.padEnd(100), 12, './src/a.css', 12, null]
  ])(
    'reads the column Dart Sass prints after the line in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    ['  At Foo.java:[line 12]', 6, 'Foo.java', 12, null],
    [
      'H C NP: Possible null pointer  At /home/u/app/Foo.java:[lines 12-14]',
      48,
      '/home/u/app/Foo.java',
      12,
      null
    ],
    ['  At Foo.java:[line x]', 6, 'Foo.java', null, null]
  ])(
    'reads the line SpotBugs prints after the path in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    ['[ERROR] /home/u/app/A.kt: (12, 5) Unresolved reference: x', 12, '/home/u/app/A.kt', 12, 5],
    ['e: C:\\src\\app\\A.kt: (3, 14): Unresolved reference: x', 8, 'C:\\src\\app\\A.kt', 3, 14],
    ['Changed src/a.ts: (12) files', 9, 'src/a.ts', null, null],
    ['e: /src/A.kt: (99999999999999999999, 5): x', 5, '/src/A.kt', null, null]
  ])(
    'reads the line and column kotlinc prints after %s',
    (lineText, column, pathText, line, col) => {
      expect(readingsAt(lineText, column)).toContainEqual({ pathText, line, column: col })
    }
  )

  it.each([
    ['  in "/home/u/app/ci.yaml", line 12, column 5', 8, '/home/u/app/ci.yaml', 12, 5],
    [
      "The error appears to be in '/home/u/app/play.yml': line 12, column 5, but may",
      30,
      '/home/u/app/play.yml',
      12,
      5
    ],
    ['/home/u/app/a.js: line 12, col 5, Missing semicolon.', 3, '/home/u/app/a.js', 12, 5],
    ['see src/a.ts line 3, column 5x', 5, 'src/a.ts', 3, null],
    ['  in "/home/u/app/ci.yaml", line 12, column 5x', 8, '/home/u/app/ci.yaml', 12, null],
    [
      '  in "/home/u/app/ci.yaml", line 12, column 99999999999999999999',
      8,
      '/home/u/app/ci.yaml',
      12,
      null
    ]
  ])(
    'reads the column printed after the line in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    ['  File "src/a.ml", line 12, characters 5-10:', 8, 'src/a.ml', 12, 6],
    ['File "./src/a.v", line 3, characters 0-4:', 6, './src/a.v', 3, 1],
    ['File "src/a.ml", line 12, characters 5x:', 8, 'src/a.ml', 12, null],
    ['File "bin/main.ml", lines 5-7, characters 2-10:', 8, 'bin/main.ml', 5, 3],
    ['File "bin/main.ml", lines 5-7:', 8, 'bin/main.ml', 5, null]
  ])(
    'reads the column OCaml, Reason and Coq print after the line in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    ['src/Main.hx:12: characters 5-10 : error', 2, 'src/Main.hx', 12, 5],
    ['src/Main.hx:12: character 5 : error', 2, 'src/Main.hx', 12, 5],
    ['At C:\\src\\a.ps1:12 char:5', 5, 'C:\\src\\a.ps1', 12, 5],
    ['see src/a.ts:12: characters are cool', 5, 'src/a.ts', 12, null],
    ['see src/a.ts:12 char:x', 5, 'src/a.ts', 12, null],
    ['res/style.css:12: characters 5-10', 3, 'res/style.css', 12, 5],
    ['At src/style.scss:12 char:5', 5, 'src/style.scss', 12, 5],
    ['src/main.vala:12: characters 5-10', 3, 'src/main.vala', 12, 5],
    ['src/parser.y:12 char:5', 3, 'src/parser.y', 12, 5]
  ])(
    'reads the column Haxe and PowerShell print after the line in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    ['./x.fish (line 12): Expected a command', 3, './x.fish', 12],
    [
      '~/.config/fish/config.fish (line 3): Unexpected end of string',
      5,
      '~/.config/fish/config.fish',
      3
    ],
    ['see ./x.fish (line 12) later', 4, './x.fish', null],
    ['see ./x.fish (line x):', 4, './x.fish', null]
  ])(
    'reads the line fish prints after a script path in %s',
    (lineText, hoverColumn, pathText, line) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column: null })
    }
  )

  it.each([
    [
      'SyntaxError: /home/u/app/a.js: Unexpected token, expected "," (12:5)',
      13,
      '/home/u/app/a.js',
      12,
      6
    ],
    [
      '[error] /home/u/app/a.js: SyntaxError: Unexpected token (12:5)',
      9,
      '/home/u/app/a.js',
      12,
      5
    ],
    ['/home/u/app/a.js: Unexpected token (2:0)', 3, '/home/u/app/a.js', 2, 1],
    ['see /home/u/app/a.js: note (12:5) tail', 8, '/home/u/app/a.js', null, null],
    ['/home/u/app/a.js: line 12, col 5, Unexpected token (3:4)', 3, '/home/u/app/a.js', 12, 5]
  ])(
    'reads the location Babel and Prettier print after %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    ['boom at a.pl line 3.', 9, 'a.pl', 3],
    ['boom at /home/u/lib/Foo.pm line 42, <STDIN> line 1.', 12, '/home/u/lib/Foo.pm', 42],
    ['PHP Warning:  Undefined variable $y in /home/u/a.php on line 12', 41, '/home/u/a.php', 12],
    ['Breakpoint 1 at 0x1155: file a.c, line 3.', 30, 'a.c', 3],
    ['Assertion failed: (x > 0), function main, file a.c, line 12.', 48, 'a.c', 12],
    ['./deploy.sh: line 7: foo: command not found', 3, './deploy.sh', 7],
    ['/home/u/app/script.groovy: 5: unexpected token: }', 3, '/home/u/app/script.groovy', 5],
    ['script.groovy: 12: Apparent variable', 2, 'script.groovy', 12],
    ['see src/a.ts lines 3', 5, 'src/a.ts', null],
    ['see src/a.ts linear 3', 5, 'src/a.ts', null],
    ['see src/a.ts line 3x', 5, 'src/a.ts', null]
  ])(
    'reads the line Perl, PHP, shells and Groovy print after %s',
    (lineText, column, pathText, line) => {
      expect(readingsAt(lineText, column)).toContainEqual({ pathText, line, column: null })
    }
  )

  it.each([
    ['src/a.cpp(12): error C2065: undeclared identifier', 3, 'src/a.cpp', 12, null],
    ['C:\\src\\Program.cs(12,25): error CS0103: no such name', 4, 'C:\\src\\Program.cs', 12, 25],
    ['src/a.cs(7): warning CS0168: unused', 3, 'src/a.cs', 7, null],
    ['C:\\My App\\src\\a.cs(5,2): warning CS0168', 4, 'C:\\My App\\src\\a.cs', 5, 2],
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
    ['see a.js (12:x)', 5, 'a.js', null, null]
  ])(
    'reads the line and column MSVC, dotnet, VB, Bicep, Nim, FreePascal, GHC and Rollup print after %s',
    (lineText, column, pathText, line, lineColumn) => {
      const readings = readingsAt(lineText, column).filter((link) => link.pathText === pathText)
      expect(readings).toEqual([{ pathText, line, column: lineColumn }])
    }
  )

  it('reads the line and column printed after a quoted path', () => {
    // Why every reading: a click keeps the first reading of a path, so none may drop the line.
    const spaced = readingsAt('"src/my file.ts":12:4', 3)
    expect(spaced).toContainEqual({ pathText: 'src/my file.ts', line: 12, column: 4 })
    expect(spaced).not.toContainEqual({ pathText: 'src/my file.ts', line: null, column: null })
    const windows = readingsAt("error at 'C:\\My Docs\\a.ts':7", 15)
    expect(windows).toContainEqual({ pathText: 'C:\\My Docs\\a.ts', line: 7, column: null })
    expect(windows).not.toContainEqual(
      expect.objectContaining({ pathText: 'C:\\My Docs\\a.ts', line: null })
    )
    expect(readingsAt('"src/a.ts":12', 3)).toEqual([
      { pathText: 'src/a.ts', line: 12, column: null }
    ])
    // Compact JSON values are not line numbers.
    expect(readingsAt('{"src/a.ts":95,"dist/b.js":40213}', 3)).toEqual([
      { pathText: 'src/a.ts', line: null, column: null }
    ])
    expect(readingsAt('{"src/a.ts":95,"dist/b.js":40213}', 18)).toEqual([
      { pathText: 'dist/b.js', line: null, column: null }
    ])
    expect(readingsAt('{"src/a.ts":87.5,"src/b.ts":12e3}', 3)).toEqual([
      { pathText: 'src/a.ts', line: null, column: null }
    ])
    expect(readingsAt('{"src/a.ts":87.5,"src/b.ts":12e3}', 19)).toEqual([
      { pathText: 'src/b.ts', line: null, column: null }
    ])
    // Spaced JSON values are not line numbers either.
    expect(readingsAt('{"src/a.ts":95, "dist/b.js":4}', 3)).toEqual([
      { pathText: 'src/a.ts', line: null, column: null }
    ])
    expect(readingsAt('{"src/a.ts":95, "dist/b.js":4}', 19)).toEqual([
      { pathText: 'dist/b.js', line: null, column: null }
    ])
    expect(readingsAt('["src/a.ts":12:4]', 3)).toEqual([
      { pathText: 'src/a.ts', line: 12, column: 4 }
    ])
    expect(readingsAt('"src/a.ts":12:4, then', 3)).toEqual([
      { pathText: 'src/a.ts', line: 12, column: 4 }
    ])
  })

  it('reads a quoted path whose first word has a space', () => {
    expect(pathTexts("print(b'my dir/a.txt')")).toContain('my dir/a.txt')
    expect(pathTexts("open 'my dir/a.txt'")).toContain('my dir/a.txt')
    expect(pathTexts("other/'my dir/a.txt'")).not.toContain('my dir/a.txt')
    expect(pathTexts("'my file.txt'  'other file.md'")).toEqual(
      expect.arrayContaining(['my file.txt', 'other file.md'])
    )
    expect(pathTexts("can't open 'my dir/a.txt'")).toContain('my dir/a.txt')
    expect(pathTexts("see 'https://x.com/a b'")).toEqual([])
    expect(pathTexts('say "hello world" twice')).toEqual([])
    // Growth already reads it, so the quotes add no second copy.
    expect(pathTexts('File "/my dir/a.py", line 42')).toEqual(['/my', 'dir/a.py', '/my dir/a.py'])
  })

  describe('extractTerminalFileLinks local path tokens', () => {
    it('keeps a line-range suffix in the link and opens at its start', () => {
      const [link] = extractTerminalFileLinks('fakesnow/cursor.py:447-464')
      expect(link).toMatchObject({
        pathText: 'fakesnow/cursor.py',
        line: 447,
        column: null,
        displayText: 'fakesnow/cursor.py:447-464'
      })
      expect(resolveTerminalFileLink(link, '/repo')).toEqual({
        absolutePath: '/repo/fakesnow/cursor.py',
        line: 447,
        column: null
      })
    })

    it('keeps Unicode path segments in the detected range', () => {
      expect(extractTerminalFileLinks('/tmp/报告.html').map((link) => link.displayText)).toEqual([
        '/tmp/报告.html'
      ])
      expect(
        extractTerminalFileLinks('docs/café/report.pdf').map((link) => link.displayText)
      ).toEqual(['docs/café/report.pdf'])
    })

    it.each([
      ['@scope/pkg/src/a.ts:3', { pathText: '@scope/pkg/src/a.ts', line: 3 }],
      [' FAIL  @scope/pkg/src/a.test.ts > adds', { pathText: '@scope/pkg/src/a.test.ts' }],
      ['(@scope/pkg/a.ts)', { pathText: '@scope/pkg/a.ts' }]
    ] as const)('offers the scoped-package reading of %s', (line, expected) => {
      expect(allReadings(line)).toContainEqual(expect.objectContaining(expected))
    })

    it('does not linkify root-only or relative trailing separator tokens', () => {
      expect(extractTerminalFileLinks('progress 1 / 3')).toEqual([])
      expect(extractTerminalFileLinks('/')).toEqual([])
      expect(extractTerminalFileLinks('./')).toEqual([])
      expect(extractTerminalFileLinks('../')).toEqual([])
      expect(extractTerminalFileLinks('~/')).toEqual([])
      expect(extractTerminalFileLinks('C:\\')).toEqual([])
    })

    // A spaced guess must never hide the plain path; the host keeps whichever exists.

    it('detects framework route paths with bracket and paren segments', () => {
      const links = extractTerminalFileLinks(
        'Error in app/(shop)/products/[productId]/page.tsx:42:7'
      )
      expect(links).toHaveLength(1)
      expect(links[0]).toMatchObject({
        pathText: 'app/(shop)/products/[productId]/page.tsx',
        line: 42,
        column: 7,
        displayText: 'app/(shop)/products/[productId]/page.tsx:42:7'
      })
    })
  })

  it('resolves tilde-prefixed paths against explicit terminal home when cwd is outside home', () => {
    expect(
      resolveTerminalFileLink(
        {
          pathText: '~/Documents/Path/file_name',
          line: null,
          column: null,
          startIndex: 0,
          endIndex: 26,
          displayText: '~/Documents/Path/file_name'
        },
        '/workspace/project',
        '/home/alice'
      )
    ).toEqual({
      absolutePath: '/home/alice/Documents/Path/file_name',
      line: null,
      column: null
    })
  })

  it('keeps a path spanning prose apart from the paths written in it', () => {
    const { links, guesses } = extractTerminalFileLinkReadings(
      '● Wrote ~/x/notes.md. It covers setup and/or teardown.'
    )
    expect(links.map((link) => link.pathText)).toEqual(['~/x/notes.md', 'and/or'])
    expect(guesses.map((link) => link.pathText)).toContain('~/x/notes.md. It covers setup')
  })

  it.each([
    ['docs/README.md:12:3', 'docs/README.md', 12],
    ['/Users/a/My  Folder/file.ts:3', '/Users/a/My  Folder/file.ts', 3],
    ['docs/My  Folder/file.ts', 'docs/My  Folder/file.ts', null]
  ])('takes OSC hyperlink target %s as written', (target, pathText, line) => {
    const osc = classifyTerminalOscLinkTarget(target, {
      windowsPathsFirst: false,
      allowUncHost: false
    })
    expect(osc).toMatchObject({ kind: 'path', link: { pathText, line } })
  })

  it.each([
    ['D:/tmp/test.md#L11', true, 'D:/tmp/test.md', 11, null],
    ['D:/tmp/test.md#L11-13', true, 'D:/tmp/test.md', 11, null],
    ['D:/tmp/test.md#L11-L13', true, 'D:/tmp/test.md', 11, null],
    ['D:/tmp/notes#1.md', true, 'D:/tmp/notes#1.md', null, null],
    ['/tmp/test.md#L11', false, '/tmp/test.md', 11, null],
    ['/tmp/test.md#L11C4-L13', false, '/tmp/test.md', 11, 4],
    ['/tmp/mod.py#L10C0', false, '/tmp/mod.py', 10, null],
    ['/tmp/mod.py#L0', false, '/tmp/mod.py', null, null],
    ['docs/notes#1.md', false, 'docs/notes#1.md', null, null]
  ])(
    'reads a line fragment on OSC hyperlink path %s',
    (target, windowsPathsFirst, pathText, line, column) => {
      const osc = classifyTerminalOscLinkTarget(target, { windowsPathsFirst, allowUncHost: false })
      expect(osc).toMatchObject({ kind: 'path', link: { pathText, line, column } })
    }
  )

  it.each([
    'file:///D:/tmp/test.md#L11-L13',
    'file:///D:/tmp/test.md#L11-13',
    'file:///D:/tmp/test.md:10#L11-L13'
  ])('reads the start line of file URL line-range fragment %s', (target) => {
    const osc = classifyTerminalOscLinkTarget(target, {
      windowsPathsFirst: true,
      allowUncHost: false
    })
    expect(osc).toMatchObject({
      kind: 'file-url',
      target: { filePath: 'D:/tmp/test.md', line: 11 }
    })
  })

  it.each([
    ['file:///tmp/report%3A12', '/tmp/report:12', null, null],
    ['file:///tmp/report%3A12:8:3', '/tmp/report:12', 8, 3],
    ['file:///tmp/report%3A12:8:3#L20C5', '/tmp/report:12', 20, 5],
    ['file:///tmp/a.ts:10#L20C5', '/tmp/a.ts', 20, 5],
    ['file:///tmp/a.ts:10:3#L20', '/tmp/a.ts', 20, null],
    ['file:///tmp/:10#L20', '/tmp/:10', 20, null]
  ])('resolves filename colons and the line of file URL %s', (target, filePath, line, column) => {
    const osc = classifyTerminalOscLinkTarget(target, {
      windowsPathsFirst: false,
      allowUncHost: false
    })
    expect(osc).toEqual({ kind: 'file-url', target: { filePath, line, column } })
  })

  it.each([
    ['file:///tmp/mod.py:1:0', 1, null],
    ['file:///tmp/mod.py:0:5', null, null],
    ['file:///tmp/mod.py:0-5', null, null],
    ['file:///tmp/mod.py#L10C0', 10, null],
    ['file:///tmp/mod.py#L0', null, null],
    ['file:///tmp/mod.py:10#L0', 10, null]
  ])('drops 0-based positions from file URL %s', (target, line, column) => {
    const osc = classifyTerminalOscLinkTarget(target, {
      windowsPathsFirst: false,
      allowUncHost: false
    })
    expect(osc).toEqual({ kind: 'file-url', target: { filePath: '/tmp/mod.py', line, column } })
  })

  it('does not read a malformed URL OSC hyperlink target as a path', () => {
    const osc = classifyTerminalOscLinkTarget('https://exa mple.com', {
      windowsPathsFirst: false,
      allowUncHost: false
    })
    expect(osc).toBeNull()
  })

  it.each([
    '\\\\attacker.example\\share\\file.txt',
    '//attacker.example/share/file.txt',
    '\\\\?\\UNC\\attacker.example\\share\\file.txt',
    'file://attacker.example/share/file.txt',
    'file:////attacker.example/share/file.txt'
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
    ['file://Dev-Mac.local/C:/work/a.ts#L3', 'C:/work/a.ts', 3]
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
    ['docs/가이드.md와 docs/설치.md를 고쳤습니다', ['docs/가이드.md', 'docs/설치.md']],
    ['package.json에 스크립트를 추가했습니다', ['package.json']],
    ['见src/a.ts文件已改', ['src/a.ts']],
    ['在src/config.json', ['src/config.json']],
    ['ファイルはdocs/メモ/a.mdです', ['docs/メモ/a.md']],
    ['在src/foo/메모', ['src/foo/메모']],
    ['打开 作业1/main.py文件', ['作业1/main.py']],
    ['資料2024/report.mdを開いて', ['資料2024/report.md']]
  ])('offers the paths in %s without the prose glued onto them', (line, paths) => {
    expect(pathTexts(line)).toEqual(expect.arrayContaining(paths))
  })

  it.each([
    ['文档/README.md', '/README.md'],
    ['文档\\README.md', '\\README.md'],
    ['见//host/share/a.ts', '//host/share/a.ts']
  ])('does not cut the folder name off %s into a root or share path', (line, cut) => {
    expect(pathTexts(line)).not.toContain(cut)
  })

  it.each([
    ['旧README.md', 'README.md'],
    ['仕様書v2.md', 'v2.md'],
    ['Übungen/blatt1.pdf', 'bungen/blatt1.pdf']
  ])('does not cut %s into a different file name', (line, cut) => {
    expect(pathTexts(line)).not.toContain(cut)
  })

  it('keeps a path cut from prose glued on its left a guess', () => {
    const { links, guesses } = extractTerminalFileLinkReadings('见src/a.ts文件已改')
    expect(links.map((link) => link.pathText)).not.toContain('src/a.ts')
    expect(guesses.map((link) => link.pathText)).toContain('src/a.ts')
  })

  it('keeps a bare name with glued prose a guess so a tap on prose still reaches the TUI', () => {
    const { links, guesses } = extractTerminalFileLinkReadings('console.log를 호출합니다')
    expect(links).toEqual([])
    expect(guesses.map((link) => link.pathText)).toEqual(['console.log'])
  })

  it.each([
    ['.', '.'],
    ['\\)', ')']
  ])('preserves filename punctuation %s in a Markdown file URI', (suffix, filenameSuffix) => {
    const destination = `file:///tmp/report.md${suffix}`
    expect(extractTerminalFileLinks(`[Open report](${destination})`)).toEqual([
      {
        pathText: `/tmp/report.md${filenameSuffix}`,
        line: null,
        column: null,
        startIndex: 14,
        endIndex: 14 + destination.length,
        displayText: destination
      }
    ])
  })

  it.each([
    ['src/a.ts#L10C5', 'src/a.ts', 10, 5],
    ['/tmp/a.ts#L10C5-L12', '/tmp/a.ts', 10, 5],
    ['/tmp/a.ts#L10', '/tmp/a.ts', 10, null],
    ['src/a.ts:10#L20C5', 'src/a.ts', 20, 5]
  ])(
    'reads the line and column of Markdown destination %s',
    (destination, pathText, line, column) => {
      expect(extractTerminalFileLinks(`[a.ts](${destination})`)).toMatchObject([
        { pathText, line, column }
      ])
    }
  )

  it.each([
    ['see src/foo.ts#L10C5 ok', 'src/foo.ts', 10, 5, 'src/foo.ts#L10C5'],
    ['see README.md#L10-L20 ok', 'README.md', 10, null, 'README.md#L10-L20'],
    ['see docs/i18n.md#L10n-guide ok', 'docs/i18n.md', null, null, 'docs/i18n.md'],
    ['see src/foo.ts:10#L0 ok', 'src/foo.ts', 10, null, 'src/foo.ts:10#L0']
  ])(
    'reads the #L fragment of plain-text path %j',
    (lineText, pathText, line, column, displayText) => {
      expect(extractTerminalFileLinks(lineText)).toMatchObject([
        { pathText, line, column, displayText }
      ])
    }
  )

  it.each([
    [['see src/components/Butt', 'on.tsx#L10 ok'], 10, null],
    [['see src/components/Butt', 'on.tsx#L10C5'], 10, 5],
    [['(src/components/Butt', 'on.tsx#L10-L20', ')'], 10, null],
    [['(src/components/Butt', 'on.tsx#anchor', ')'], null, null],
    [['(src/components/Butt', 'on.tsx#L10abc', ')'], null, null],
    [['(src/components/Butt', `${' '.repeat(14)}on.tsx#L10abc)`], null, null]
  ])('links the whole path hard-wrapped as %j', async (rows, line, column) => {
    const terminal = new Terminal({ cols: 24, rows: 3, allowProposedApi: true })
    await new Promise<void>((resolve) => terminal.write(rows.join('\r\n'), resolve))
    const { links } = findTerminalFileLinksAtBufferPosition(
      terminal.buffer.active,
      { x: 2, y: 2 },
      terminal.cols
    )
    expect(links[0]).toMatchObject({ pathText: 'src/components/Button.tsx', line, column })
    terminal.dispose()
  })

  describe('plain-text file:// URIs', () => {
    it('does not also emit a bare-path link for the URI body', () => {
      const links = extractTerminalFileLinks('file:///Users/dev/orca/report.html')
      expect(links.map((link) => link.displayText)).toEqual(['file:///Users/dev/orca/report.html'])
    })
  })
})
