import { describe, expect, it } from 'vitest'
import { readingsAt } from './terminal-file-link-readings.test-support'

describe('terminal file-link line suffix', () => {
  it.each([
    ['ERROR: (semicolon) myFile.ts[1, 14]: Missing semicolon', 20, 'myFile.ts', 1, 14],
    ['ERROR: (no-any) src/a.ts[12, 5]: Type any', 17, 'src/a.ts', 12, 5],
    ['ERROR: (no-any) C:\\src\\a.ts[3, 7]: Type any', 20, 'C:\\src\\a.ts', 3, 7]
  ])(
    'reads the location TSLint verbose prints after %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    ['> /home/u/app/src/app.py(5)main()', 4, '/home/u/app/src/app.py', 5],
    ['  /home/u/app/src/app.py(8)<module>()', 4, '/home/u/app/src/app.py', 8],
    ['> /home/u/app/src/ret.py(2)f()->7', 4, '/home/u/app/src/ret.py', 2]
  ])('reads the line pdb prints after %s', (lineText, hoverColumn, pathText, line) => {
    expect(readingsAt(lineText, hoverColumn)).toEqual([{ pathText, line, column: null }])
  })

  it('reads the line irb prints after `From: path @ line N :`', () => {
    expect(readingsAt('From: potato.rb @ line 4 :', 8)).toEqual([
      { pathText: 'potato.rb', line: 4, column: null }
    ])
  })

  it.each([
    ['  File "C:\\work\\src\\leak.py", lineno 7', 12, 'C:\\work\\src\\leak.py', 7],
    ['  File "/home/u/my app/leak.py", lineno 12', 20, '/home/u/my app/leak.py', 12]
  ])('reads the line Python tracemalloc prints in %s', (lineText, hoverColumn, pathText, line) => {
    expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column: null })
  })

  it.each([
    ['C:\\work\\tests\\math.cpp(9)', 4, 'C:\\work\\tests\\math.cpp', 9],
    ['C:\\my work\\math.cpp(9)', 12, 'C:\\my work\\math.cpp', 9],
    ['math.cpp(9)', 2, 'math.cpp', 9],
    [
      '----\nFactorials\n----\nC:\\work\\tests\\math.cpp(9)\n.......',
      25,
      'C:\\work\\tests\\math.cpp',
      9
    ]
  ])(
    'reads the line Catch2 prints on Windows at the end of %s',
    (lineText, hoverColumn, pathText, line) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column: null })
    }
  )

  it.each([
    ['   Loc: [../tests/tst_math.cpp(12)]', 12, '../tests/tst_math.cpp', 12],
    ['   Loc: [/home/u/my app/tst_math.cpp(12)]', 20, '/home/u/my app/tst_math.cpp', 12],
    ['   Loc: [tst_math.cpp(12)]', 12, 'tst_math.cpp', 12]
  ])('reads the line Qt Test prints in %s', (lineText, hoverColumn, pathText, line) => {
    expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column: null })
  })

  it.each([
    [
      "C:\\jobs\\deploy.vbs(3, 1) Microsoft VBScript runtime error: Type mismatch: 'CInt'",
      12,
      'C:\\jobs\\deploy.vbs',
      3,
      1
    ],
    ['C:\\my jobs\\a.vbs(13, 5) Deploy tool: No config', 14, 'C:\\my jobs\\a.vbs', 13, 5],
    [
      'C:\\jobs\\run.vbs(3, 1) (null): The system cannot find the file specified. ',
      12,
      'C:\\jobs\\run.vbs',
      3,
      1
    ],
    ['C:\\jobs\\job.wsf(3, 2) Microsoft VBScript runtime error: x', 12, 'C:\\jobs\\job.wsf', 3, 2]
  ])('reads the location cscript prints in %s', (lineText, hoverColumn, pathText, line, column) => {
    expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
  })

  it.each([
    ['/app/src/server.nim(28) parseConfig', 8, '/app/src/server.nim', 28, null],
    ['src/app.nim(36)          app', 6, 'src/app.nim', 36, null],
    ['C:\\my app\\src\\app.nim(12) app', 14, 'C:\\my app\\src\\app.nim', 12, null],
    ['/app/src/app.nim(12) at module app', 8, '/app/src/app.nim', 12, null],
    [
      '/app/src/app.nim(14, 26) template/generic instantiation from here',
      8,
      '/app/src/app.nim',
      14,
      26
    ],
    [
      'Error: unhandled exception: /app/src/app.nim(3, 8) `a == b`  [AssertionDefect]',
      32,
      '/app/src/app.nim',
      3,
      8
    ]
  ])('reads the location Nim prints in %s', (lineText, hoverColumn, pathText, line, column) => {
    expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
  })

  it.each([
    ['./Photos(3)', 4],
    ['see src/report.pdf(3) for more', 6],
    ['see [src/report.pdf(3)] for more', 7]
  ])('reads no line from a parenthesized number in %s', (lineText, hoverColumn) => {
    expect(readingsAt(lineText, hoverColumn).map(({ line }) => line)).toEqual([null])
  })

  it.each([
    ['src/main.f90:4.12:', 5, 'src/main.f90', 4, 13],
    ['/home/u/app/Main.F90:4.12-15:', 12, '/home/u/app/Main.F90', 4, 13],
    ['./src/legacy.f:3.4-9:', 3, './src/legacy.f', 3, 5],
    ['foo.f90:4.12:', 2, 'foo.f90', 4, 13],
    ['main.F90:4.12-15:', 2, 'main.F90', 4, 13]
  ])(
    'reads the column gfortran before 5.0 prints after the line in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    ['---- src/lib.rs - add_one (line 12) stdout ----', 8, 'src/lib.rs', 12, null],
    ['---- src/lib.rs - add_one (line 12) stderr ----', 8, 'src/lib.rs', 12, null],
    ['test src/lib.rs - add_one (line 12) ... FAILED', 8, 'src/lib.rs', 12, null],
    ['    src/lib.rs - Counter<T>::add (line 12)', 8, 'src/lib.rs', 12, null],
    ['---- src/lib.rs - (line 1) stdout ----', 8, 'src/lib.rs', 1, null]
  ])(
    'reads the line in the Rust doc test name in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    ['Error: src/main.f90, line 12: bad', 10, 'src/main.f90', 12, null],
    ['PGF90-S-0034-Syntax error at or near "x" (src/main.f90: 12)', 45, 'src/main.f90', 12, null]
  ])(
    'reads the line NAG and PGI Fortran print after the path in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    ['see src/main.ts, line 12 here', 8, 'src/main.ts', null, null],
    ['see src/lib.rs - the notes (line 12)', 8, 'src/lib.rs', null, null],
    ['PGF90-S-0034-Syntax error (src/main.c: 12)', 30, 'src/main.c', null, null]
  ])(
    'leaves a non-Fortran comma, a spaced name before a line or a non-Fortran paren unread in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  // vnu prints Java's `File.toURI()` systemId (`file:/home/u/a.html`, `file:/C:/...`) and a GNU location.
  it.each([
    [
      '"file:/home/u/a.html":5.9-10.5: error: Bad value “x” for attribute “id”.',
      3,
      '/home/u/a.html',
      5,
      9
    ],
    [
      '"file:/C:/Users/u/a.html":5.9-10.5: error: Stray end tag “div”.',
      3,
      'C:/Users/u/a.html',
      5,
      9
    ],
    [
      '"file:/home/u/my%20site/a.html":12-14: error: Unclosed element “p”.',
      3,
      '/home/u/my site/a.html',
      12,
      null
    ],
    [
      '"file:/home/u/a.html":7.2: info warning: Consider adding a “lang” attribute.',
      3,
      '/home/u/a.html',
      7,
      2
    ],
    ['"file:/home/u/a.html":14: error: End of file seen.', 3, '/home/u/a.html', 14, null]
  ])(
    'reads the location the Nu Html Checker prints after the quoted file URL in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it('reads the line httpd prints before the config path', () => {
    expect(
      readingsAt('AH00526: Syntax error on line 12 of /etc/apache2/apache2.conf:', 40)
    ).toContainEqual({ pathText: '/etc/apache2/apache2.conf', line: 12, column: null })
  })

  it('leaves a Nu Html Checker location without its closing colon unread', () => {
    expect(readingsAt('"file:/home/u/a.html":5.9 error: Bad value', 3)).toContainEqual({
      pathText: '/home/u/a.html',
      line: null,
      column: null
    })
  })

  it.each([
    ['see a.ts[12, 5] here', 5, 'a.ts', null, null],
    ['config.yaml[3]: invalid', 5, 'config.yaml', null, null],
    ['a.ts[12]: msg', 2, 'a.ts', null, null],
    ['see src/a.ts:12.5: switch statement', 5, 'src/a.ts', 12, null]
  ])(
    'leaves a prose bracket or a non-Fortran decimal unread in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    ['Error (file: /path/a.pp, line: 12, column: 5)', 15, '/path/a.pp', 12, 5],
    ['Error (file: C:\\src\\a.pp, line: 3, column: 7)', 16, 'C:\\src\\a.pp', 3, 7],
    ['Error (file: /path/a.pp, line: 12)', 15, '/path/a.pp', 12, null],
    ['see /path/a.pp, line: 12, column: 5', 6, '/path/a.pp', null, null],
    ['(file: /path/a.pp, line: 12, column: 5', 9, '/path/a.pp', null, null]
  ])(
    'reads the location Puppet prints as (file: path, line, column) in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    ['src/main.odin(45:3) Error: Undeclared name: foo', 5, 'src/main.odin', 45, 3],
    ['/home/u/proj/game.odin(7:12): Error: bad', 10, '/home/u/proj/game.odin', 7, 12],
    ['C:\\work\\main.ODIN(3:1) Error: bad', 10, 'C:\\work\\main.ODIN', 3, 1],
    ['main.odin(45:3) Error: Undeclared name: foo', 3, 'main.odin', 45, 3],
    ['/Users/u/My Proj/main.odin(45:3) Error: bad', 3, '/Users/u/My Proj/main.odin', 45, 3],
    [
      'C:\\Users\\First Last\\proj\\main.odin(3:1) Error: bad',
      5,
      'C:\\Users\\First Last\\proj\\main.odin',
      3,
      1
    ],
    ['see notes.txt(12:5) here', 8, 'notes.txt', null, null]
  ])(
    'reads the line and column Odin prints after a path in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    ['"src/main.c", line 12.5: 1506-068 (W) Operation between types', 3, 'src/main.c', 12, 5],
    [
      '"C:\\src\\a.cpp", line 4.3: 1540-0590 (I) Dereference may not conform',
      4,
      'C:\\src\\a.cpp',
      4,
      3
    ],
    ['"src/main.f90", line 12.5: 1515-019 (S) Syntax error', 5, 'src/main.f90', 12, 5]
  ])(
    'reads the column IBM XL prints after the line in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    [
      'error: cannot format /home/u/app/a.py: Cannot parse: 23:4: item.add_marker("x")',
      25,
      '/home/u/app/a.py',
      23,
      5
    ],
    ['error: cannot format src/a.py: Cannot parse: 17:0: if __name__ ==', 22, 'src/a.py', 17, 1],
    ['error: cannot format C:\\src\\a.py: Cannot parse: 3:9: x', 25, 'C:\\src\\a.py', 3, 10],
    [
      'error: cannot format src/a.py: Cannot parse for target version Python 3.11: 23:4: match x:',
      22,
      'src/a.py',
      23,
      5
    ],
    ['error: cannot format src/a.py: Cannot parse: 23:4', 22, 'src/a.py', 23, 5],
    ['error: cannot format src/a.py: Cannot parse: 23:4\n    print(', 22, 'src/a.py', 23, 5],
    ['src/a.py: cannot parse: 1:6: print(', 3, 'src/a.py', 1, 7],
    ['see src/a.py: Cannot parse: 3:9 later', 6, 'src/a.py', null, null]
  ])(
    'reads the location Black prints after a path in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    ['    (file "/home/u/app/proc.tcl" line 12)', 22, '/home/u/app/proc.tcl', 12, null],
    ['    (file "C:\\src\\proc.tcl" line 3)', 19, 'C:\\src\\proc.tcl', 3, null],
    ['    (file "my scripts/proc.tcl" line 4)', 24, 'my scripts/proc.tcl', 4, null],
    ['    (file "/home/u/app/proc.tcl\' line 12)', 22, '/home/u/app/proc.tcl', null, null],
    ['    (file "/home/u/app/proc.tcl" line 12', 22, '/home/u/app/proc.tcl', null, null],
    ['see "proc.tcl" line 3 later', 6, 'proc.tcl', null, null]
  ])(
    'reads the line Tcl prints in its (file "path" line N) wrapper in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    ["At line 5 of file app/main.f90 (unit = 5, file = 'stdin')", 18, 'app/main.f90', 5, null],
    ['At line 17 of file period.f95', 19, 'period.f95', 17, null],
    ['At line 0 of file period.f95', 19, 'period.f95', null, null]
  ])(
    'reads the line gfortran reports at runtime before the path in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    ['parse error near line 12 of file /home/u/a.m', 36, '/home/u/a.m', 12, null],
    ['error: syntax error near line 3, column 9 in file /home/u/a.m', 55, '/home/u/a.m', 3, 9],
    ["warning: potential auto-insertion of ',' near line 3 of file b.m", 62, 'b.m', 3, null],
    [
      "warning: missing semicolon near line 12, column 5 in file '/home/u/a.m'",
      61,
      '/home/u/a.m',
      12,
      5
    ],
    [
      "warning: missing semicolon near line 12, column 5 in file '/home/u/my project/a.m'",
      74,
      '/home/u/my project/a.m',
      12,
      5
    ],
    ["warning: missing semicolon near line 12, column 5 in file 'a.m'", 61, 'a.m', 12, 5],
    [
      "warning: ignoring persistent declaration near line 12 of file '/home/u/a.m'",
      65,
      '/home/u/a.m',
      12,
      null
    ],
    ['--line 23 of file refs.bib', 20, 'refs.bib', 23, null],
    ["I was expecting a `,' or a `}'---line 5 of file refs.bib", 50, 'refs.bib', 5, null],
    ['---line 12 of file chapters/intro.bib', 20, 'chapters/intro.bib', 12, null]
  ])(
    'reads the line Octave and BibTeX print before the path in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    ['  "adder.v", 4: token is \'[\'', 5, 'adder.v', 4, null],
    ['"adder.v", 0: token is \'[\'', 5, 'adder.v', null, null],
    ['see "adder.v", 4 later', 6, 'adder.v', null, null],
    ["df.loc['data.csv', 12:30]", 9, 'data.csv', null, null],
    ["d['a.py', 3:]", 4, 'a.py', null, null]
  ])(
    'reads the line Synopsys VCS prints after the quoted path in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    [
      'xmvlog: *E,NOTSTT (design.sv,132|7): expecting a statement [9(IEEE)].',
      21,
      'design.sv',
      132,
      7
    ],
    ['xmelab: *E,FOO (/home/u/pkg.sv,1|6): msg', 25, '/home/u/pkg.sv', 1, 6],
    ['a pair (design.sv,132|7) here', 8, 'design.sv', null, null]
  ])(
    'reads the line and column Cadence Xcelium prints in its paren wrapper in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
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
})
