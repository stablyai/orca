import { describe, expect, it } from 'vitest'
import { Terminal } from '@xterm/headless'
import { findTerminalFileLinksAtBufferPosition } from './terminal-link-buffer-hit-testing'
import { extractTerminalFileLinkReadings, extractTerminalFileLinks } from './terminal-links'

function readLinks(lineText: string): string[] {
  return extractTerminalFileLinks(lineText).map(
    (link) =>
      `${link.pathText}:${link.line ?? '-'}:${link.column ?? '-'} ${link.startIndex}-${link.endIndex}`
  )
}

describe('bare filename links in `ls -F` output', () => {
  it('reads the executable and symlink marks off the filename, not as globs', () => {
    expect(readLinks('run.sh*  link.txt@  *.txt  notes.*')).toEqual([
      'run.sh:-:- 0-6',
      'link.txt:-:- 9-17'
    ])
  })

  it('links extensionless executables and symlinks in ls -F and ls -lF listings', () => {
    expect(readLinks('deploy@  notes.txt  run*  실행*  src/')).toEqual([
      'deploy:-:- 0-6',
      'notes.txt:-:- 9-18',
      'run:-:- 20-23',
      '실행:-:- 26-28'
    ])
    expect(readLinks('./  ../  deploy@  icon@2x.png  run*')).toEqual([
      'deploy:-:- 9-15',
      'run:-:- 31-34'
    ])
    expect(readLinks(" 실행*\t'$tool'*   deploy@")).toEqual(['실행:-:- 1-3', 'deploy:-:- 16-22'])
    expect(readLinks("'my run* script'*  deploy@")).toEqual(['deploy:-:- 19-25'])
    expect(readLinks('-rwxr-xr-x@ 1 user staff 10 Dec 21 10:00 run*')).toEqual(['run:-:- 41-44'])
    expect(readLinks('-rwxr-xr-x 1 user staff 10 Dec 21 10:00  run*')).toEqual(['run:-:- 41-44'])
    expect(readLinks('-rwxr-xr-x 1 user staff 10 2026-12-22 09:07 run*')).toEqual(['run:-:- 44-47'])
    expect(readLinks('-rwxr-xr-x 1 user staff 10 2024-01-01  oldrun*')).toEqual([
      'oldrun:-:- 39-45'
    ])
    expect(
      readLinks('-rwxr-xr-x 1 user staff 10 2026-12-22 09:07:04.572278765 -0800 run*')
    ).toEqual(['run:-:- 63-66'])
    expect(readLinks('-rwxr-xr-x 1 user staff 10 Dec 21 10:00:05 2026 run*')).toEqual([
      'run:-:- 48-51'
    ])
    expect(readLinks('-rwxr-xr-x 1 user staff 10 21. Dez 10:00 run*')).toEqual(['run:-:- 41-44'])
    expect(readLinks('-rwxr-xr-x 1 user staff 10 2024년 12월 21일 run*')).toEqual(['run:-:- 41-44'])
    expect(readLinks('-rwxr-xr-x 1 user staff 10 2024. 12. 21. run*')).toEqual(['run:-:- 41-44'])
    expect(readLinks('lrwxr-xr-x@  1 user staff  9 Dec 21 10:00 deploy@ -> run')).toEqual([
      'deploy:-:- 42-48'
    ])
    expect(readLinks('lrwxrwxrwx 1 user user  3 Dec 21 10:00 deploy -> run*')).toEqual([
      'run:-:- 49-52'
    ])
    expect(readLinks('lrwxrwxrwx 1 user user  9 Dec 21 10:00 my deploy -> run*')).toEqual([
      'run:-:- 52-55'
    ])
    expect(readLinks('lrwxrwxrwx - user 22 Dec 09:12 -M 󰁄 deploy@ -> run')).toEqual([
      'deploy:-:- 37-43'
    ])
    expect(readLinks('.rwxr-xr-x 10 user 22 Dec 09:12 -M 󰁄 run*')).toContain('run:-:- 38-41')
    expect(readLinks('.rwxr-xr-x 10 user 22 Dec 09:12 22 Dec 09:13 run*')).toContain(
      'run:-:- 45-48'
    )
    expect(readLinks('12345 4 -rwxr-xr-x. 1 user user 10 Dec 21 10:00 run*')).toEqual([
      'run:-:- 48-51'
    ])
    expect(readLinks('build*  deploy* run*    test*')).toEqual([
      'build:-:- 0-5',
      'deploy:-:- 8-14',
      'run:-:- 16-19',
      'test:-:- 24-28'
    ])
    expect(readLinks('README        deploy*       node_modules/ run*          test*')).toEqual([
      'README:-:- 0-6',
      'deploy:-:- 14-20',
      'run:-:- 42-45',
      'test:-:- 56-60'
    ])
    expect(readLinks('docker-compose* node@           npx@            terraform*')).toEqual([
      'docker-compose:-:- 0-14',
      'node:-:- 16-20',
      'npx:-:- 32-35',
      'terraform:-:- 48-57'
    ])
  })

  it.each([
    'const char* name = foo(Node* next, FILE* fp);',
    '    int x;  char*  ptr;',
    '\tconst\tchar*\tptr;',
    ' char*',
    'char*  ptr;',
    'char* ptr;  #todo',
    'yield* gen()  /*comment*/',
    '----------  foo*',
    '.--------- foo*',
    "error: cannot convert 'char*' to 'int*'",
    '"const char* ptr = NULL;"',
    "'cannot convert char* to int*'",
    '"error: cannot convert"  char*',
    'rm -rf build* dist* && ls test*',
    '*very important*',
    'function* gen() { yield* other() }',
    'Bash(git diff*)',
    'ssh user@ host',
    'TODO* FIXME*',
    'TODO*  fix this',
    'foo* | bar*  | baz',
    '[docs](https://example.com)  char*',
    'https://example.com/  main*   done',
    'drwxr-xr-x@',
    'drwxr-xr-x@  2 user staff  64 Dec 21 10:00 docs',
    '-rw-r--r-- 1 user staff 10 Dec 21 10:00 run*',
    '-rwxr-xr-x 1 user@ staff 10 Dec 21 10:00 app',
    "-rwxr-xr-x 1 user staff 10 Dec 21 10:00 'my run* script'*",
    'lrwxrwxrwx 1 user user  9 Dec 21 10:00 deploy -> my run*',
    'ls: cannot access run*: No such file',
    'run  deploy  run를  123*  $50*  echo $HOME*'
  ])('does not link extensionless * or @ outside ls listings: %s', (lineText) => {
    expect(extractTerminalFileLinkReadings(lineText)).toEqual({
      links: [],
      guesses: [],
      repoRootGuesses: []
    })
  })

  it('does not split unquoted spaced filenames in recognized long ls -F listings or strip misplaced marks', () => {
    for (const lineText of [
      '-rwxr-xr-x 1 user staff 10 Dec 21 10:00 my run*',
      '-rwxr-xr-x 1 user staff 10 Dec 21 10:00 my run.sh*',
      '-rwxr-xr-x 1 user staff 10 Dec 21 10:00 my Makefile*',
      '-rwxr-xr-x 1 user staff 10 Dec 21 10:00 2026 run*',
      '-rwxr-xr-x 1 user staff 10 Dec 21 10:00 Dec 21 10:00 run*',
      '-rwxr-xr-x 1 user staff 10 1734800000 run*',
      '-rwxr-xr-x 1 user.name@ staff 10 Dec 21 10:00 app',
      '-rwxr-xr-x 1 user.name@ staff 10 1734800000 app',
      '-rwxr-xr-x 1 user.name* staff 10 1734800000 app',
      '-rw-r--r-- 1 user staff 10 Dec 21 10:00 run.sh*',
      '-rw-r--r-- 1 user staff 10 1734800000 run.sh*',
      'lrwxr-xr-x 1 user staff 9 Dec 21 10:00 my deploy@ -> target',
      'lrwxr-xr-x 1 user staff 9 Dec 21 10:00 my deploy@',
      'lrwxrwxrwx 1 user user  6 Dec 22 09:13 foo* -> target',
      'lrwxrwxrwx 1 user user  6 1734800000 foo.sh* -> target',
      'lrwxrwxrwx 1 user user  9 Dec 21 10:00 deploy -> my run.sh*',
      'lrwxrwxrwx 1 user user  9 1734800000 deploy -> my run.sh*',
      'lrwxrwxrwx - user 1734800000 deploy@ -> 22 Dec 09:12 target@'
    ]) {
      expect(extractTerminalFileLinkReadings(lineText), lineText).toEqual({
        links: [],
        guesses: [],
        repoRootGuesses: []
      })
    }

    expect(
      extractTerminalFileLinkReadings(
        '4.0Ki -rwxr-xr-x 1 user staff 10 Dec 21 10:00 my run.sh*'
      ).links.map((link) => link.pathText)
    ).not.toContain('run.sh')

    expect(
      extractTerminalFileLinkReadings('.rwxr-xr-x 10 user 22 Dec 09:12 -M my run.sh*').links.map(
        (link) => link.pathText
      )
    ).not.toContain('run.sh')
    expect(
      extractTerminalFileLinkReadings(
        '-rwxr-xr-x 1 user staff 10 Dec 21 10:00 my Makefile*',
        false,
        {
          trimmedLineStart: true
        }
      )
    ).toEqual({ links: [], guesses: [], repoRootGuesses: [] })
  })

  it('keeps linking marked dotted and known names when a long listing uses an unrecognized time format', () => {
    expect(readLinks('-rwxr-xr-x 1 user group 123 1700000000 run.sh*')).toEqual([
      'run.sh:-:- 39-45'
    ])
    expect(readLinks('-rwxr-xr-x 1 user group 123 1700000000 Makefile*')).toEqual([
      'Makefile:-:- 39-47'
    ])
    expect(readLinks('lrwxr-xr-x 1 user group 9 1700000000 link.txt@ -> target')).toEqual([
      'link.txt:-:- 37-45'
    ])
    expect(readLinks('.rwxr-xr-x 10 user run.sh*')).toContain('run.sh:-:- 19-25')
  })

  it('does not link extensionless * or @ next to inline comments, paths, markdown links, or macOS dir modes', () => {
    expect(readLinks('char* ptr;  // name')).toEqual([])
    expect(readLinks('char*  // comment')).toEqual([])
    expect(readLinks('char*  src/foo.ts')).toEqual(['src/foo.ts:-:- 7-17'])
    expect(readLinks('~/dev/pure main*')).toEqual(['~/dev/pure:-:- 0-10'])
    expect(readLinks('~/dev/pure/ main*   12:34:56')).toEqual(['~/dev/pure/:-:- 0-11'])
    expect(readLinks('See [docs](README.md)  char*')).toEqual(['README.md:-:- 11-20'])
    expect(readLinks('drwxr-xr-x@  4 user staff 128 Dec 21 10:00 .git')).toEqual(['.git:-:- 43-47'])
  })

  it('does not link indented * tokens when buffer hit-testing trims hard-wrap candidates', async () => {
    const terminal = new Terminal({ cols: 80, rows: 2, allowProposedApi: true })
    try {
      await new Promise<void>((resolve) => terminal.write('    char*  dir/', resolve))
      expect(
        findTerminalFileLinksAtBufferPosition(terminal.buffer.active, { x: 5, y: 1 }, terminal.cols)
      ).toEqual({ links: [], guesses: [], repoRootGuesses: [] })
    } finally {
      terminal.dispose()
    }
  })

  it('keeps ls -F column marks beside a filename that starts with two dots', () => {
    expect(readLinks('..notes.md  run*  deploy@')).toEqual([
      '..notes.md:-:- 0-10',
      'run:-:- 12-15',
      'deploy:-:- 18-24'
    ])
  })

  it('keeps marked extensionless $ names in ls -F output as host-checked guesses', () => {
    const { links, guesses } = extractTerminalFileLinkReadings('$tool*  $50*')
    expect(links).toEqual([])
    expect(guesses.map((link) => `${link.pathText} ${link.startIndex}-${link.endIndex}`)).toEqual([
      '$tool 0-5'
    ])
  })
})
