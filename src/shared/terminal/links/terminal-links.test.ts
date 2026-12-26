import { describe, expect, it } from 'vitest'
import { classifyTerminalOscLinkTarget } from './terminal-osc-link-target'
import { isPathInsideWorktree, toWorktreeRelativePath } from './terminal-links'
import { readingsAt } from './terminal-file-link-readings.test-support'

describe('terminal path helpers', () => {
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
    ['see a.js (12:x)', 5, 'a.js', null, null],
    ['  at file:///home/u/a.mjs?mtime=17:7:31', 5, '/home/u/a.mjs', 7, 31]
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
      'npm error JSON.parse Invalid package.json: JSONParseError: Expected double-quoted property name in JSON at position 122 (line 8 column 1) while parsing near "...\\n<<<<<<< HEAD\\n..."',
      30,
      'package.json',
      8,
      1
    ],
    [
      `JSONError: Expected ',' or '}' after property value in JSON at position 46 (line 4 column 3) while parsing '{  "main": "./a.js"' in /home/u/my app/package.json`,
      140,
      '/home/u/my app/package.json',
      4,
      3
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
})
