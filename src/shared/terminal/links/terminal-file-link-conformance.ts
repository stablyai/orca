export type TerminalFileLinkTapExpectation = {
  pathText: string
  line: number | null
  column: number | null
}

export type TerminalFileLinkTapConformanceCase = {
  name: string
  lineText: string
  tapText: string
  expected: TerminalFileLinkTapExpectation | null
  windowsHost?: boolean
}

export function columnForTerminalFileLinkTap(testCase: TerminalFileLinkTapConformanceCase): number {
  const column = testCase.lineText.indexOf(testCase.tapText)
  if (column === -1) {
    throw new Error(`Tap text "${testCase.tapText}" not found in "${testCase.lineText}"`)
  }
  return column
}

export const TERMINAL_FILE_LINK_TAP_CONFORMANCE_CASES: TerminalFileLinkTapConformanceCase[] = [
  {
    name: 'absolute path',
    lineText: 'created /tmp/out/report.html for you',
    tapText: 'report',
    expected: { pathText: '/tmp/out/report.html', line: null, column: null }
  },
  {
    name: 'relative path with line and column',
    lineText: 'see src/components/Button.tsx:12:7 here',
    tapText: 'Button',
    expected: { pathText: 'src/components/Button.tsx', line: 12, column: 7 }
  },
  {
    name: 'relative markdown path with line',
    lineText: 'documented in docs/terminal-scroll-intent-architecture.md:230',
    tapText: 'terminal-scroll',
    expected: {
      pathText: 'docs/terminal-scroll-intent-architecture.md',
      line: 230,
      column: null
    }
  },
  {
    name: 'relative path with line range',
    lineText: 'see fakesnow/cursor.py:447-464 here',
    tapText: 'cursor',
    expected: { pathText: 'fakesnow/cursor.py', line: 447, column: null }
  },
  {
    name: 'relative path with line range at range end',
    lineText: 'see fakesnow/cursor.py:447-464 here',
    tapText: '464',
    expected: { pathText: 'fakesnow/cursor.py', line: 447, column: null }
  },
  {
    name: 'tilde path',
    lineText: 'wrote ~/Documents/notes.md',
    tapText: 'notes',
    expected: { pathText: '~/Documents/notes.md', line: null, column: null }
  },
  {
    name: 'directory segment containing a space',
    lineText: '/Users/me/My Project/readme.md done',
    tapText: 'readme',
    expected: { pathText: '/Users/me/My Project/readme.md', line: null, column: null }
  },
  {
    name: 'spaced path with line and column',
    lineText: 'wrote /tmp/orca report/result.json:12:3 for you',
    tapText: 'result',
    expected: { pathText: '/tmp/orca report/result.json', line: 12, column: 3 }
  },
  {
    name: 'spaced path with dotted directory',
    lineText: 'wrote /tmp/v1.2 reports/result.json for you',
    tapText: 'v1.2',
    expected: { pathText: '/tmp/v1.2 reports/result.json', line: null, column: null }
  },
  {
    name: 'spaced path with dotted directory at line end',
    lineText: 'wrote /tmp/v1.2 reports/result.json',
    tapText: 'result',
    expected: { pathText: '/tmp/v1.2 reports/result.json', line: null, column: null }
  },
  {
    name: 'spaced path at line end',
    lineText: 'wrote /tmp/final report.json',
    tapText: 'report',
    expected: { pathText: '/tmp/final report.json', line: null, column: null }
  },
  {
    name: 'path followed by prose ending in a filename',
    lineText: '/var/log/app.log failed to start app.py',
    tapText: 'app.log',
    expected: { pathText: '/var/log/app.log', line: null, column: null }
  },
  {
    name: 'trailing prose filename stays its own tap target',
    lineText: '/var/log/app.log failed to start app.py',
    tapText: 'app.py',
    expected: { pathText: 'app.py', line: null, column: null }
  },
  {
    name: 'relative path followed by prose ending in a filename',
    lineText: 'src/main.ts uses config.yaml',
    tapText: 'main',
    expected: { pathText: 'src/main.ts', line: null, column: null }
  },
  {
    name: 'spaced filename',
    lineText: 'wrote /tmp/final report.json for you',
    tapText: 'report',
    expected: { pathText: '/tmp/final report.json', line: null, column: null }
  },
  {
    name: 'spaced path ending in a dotfile',
    lineText: 'wrote /tmp/My Project/.env for you',
    tapText: '.env',
    expected: { pathText: '/tmp/My Project/.env', line: null, column: null }
  },
  {
    name: 'first of two spaced candidates',
    lineText: 'see /tmp/a.txt and /tmp/b.txt done',
    tapText: 'a.txt',
    expected: { pathText: '/tmp/a.txt', line: null, column: null }
  },
  {
    name: 'second of two spaced candidates',
    lineText: 'see /tmp/a.txt and /tmp/b.txt done',
    tapText: 'b.txt',
    expected: { pathText: '/tmp/b.txt', line: null, column: null }
  },
  {
    name: 'Go module cache path whose capitals are escaped as !',
    lineText: '\t/root/go/pkg/mod/github.com/!burnt!sushi/toml@v1.3.2/decode.go:210 +0x276',
    tapText: 'sushi',
    expected: {
      pathText: '/root/go/pkg/mod/github.com/!burnt!sushi/toml@v1.3.2/decode.go',
      line: 210,
      column: null
    }
  },
  {
    name: 'webpack loader chain split at !',
    lineText: './node_modules/css-loader/dist/cjs.js!./src/a.css',
    tapText: 'a.css',
    expected: { pathText: './src/a.css', line: null, column: null }
  },
  {
    name: 'webpack loader chain split at ! before a lowercase path',
    lineText: './node_modules/css-loader/dist/cjs.js!src/a.css',
    tapText: 'a.css',
    expected: { pathText: 'src/a.css', line: null, column: null }
  },
  {
    name: 'Windows-host UNC path split at ! before a lowercase path',
    lineText: String.raw`\\wsl$\Ubuntu\home\u\app\dist\cjs.js!src\a.css`,
    tapText: 'cjs',
    expected: {
      pathText: String.raw`\\wsl$\Ubuntu\home\u\app\dist\cjs.js`,
      line: null,
      column: null
    },
    windowsHost: true
  },
  {
    name: 'Windows-host /E:/ path split at ! before a lowercase path',
    lineText: '/E:/proj/cjs.js!src/a.css',
    tapText: 'cjs',
    expected: { pathText: '/E:/proj/cjs.js', line: null, column: null },
    windowsHost: true
  },
  {
    name: 'Windows-host loader chain split at ! before a lowercase drive',
    lineText: String.raw`C:\app\node_modules\css-loader\dist\cjs.js!c:\app\src\a.css`,
    tapText: 'a.css',
    expected: { pathText: String.raw`c:\app\src\a.css`, line: null, column: null },
    windowsHost: true
  },
  {
    name: 'RSpec rerun example id',
    lineText: 'rspec ./spec/calc_spec.rb[1:3] # calc doubles 1',
    tapText: 'calc_spec',
    expected: { pathText: './spec/calc_spec.rb', line: null, column: null }
  },
  {
    name: 'RSpec bisect example ids',
    lineText: '  rspec ./spec/order_spec.rb[1:1,1:4] --order rand --seed 1',
    tapText: 'order_spec',
    expected: { pathText: './spec/order_spec.rb', line: null, column: null }
  },
  {
    name: 'surrounding punctuation',
    lineText: 'open (src/a.ts) now',
    tapText: 'a.ts',
    expected: { pathText: 'src/a.ts', line: null, column: null }
  },
  {
    name: 'bare filename with extension',
    lineText: 'Here you go: README.md',
    tapText: 'README',
    expected: { pathText: 'README.md', line: null, column: null }
  },
  {
    name: 'plain prose word',
    lineText: 'just some prose with no path here',
    tapText: 'prose',
    expected: null
  }
]
