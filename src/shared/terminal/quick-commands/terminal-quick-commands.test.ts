import { expect, it } from 'vitest'
import type { AgentStartupShell } from '../../agent-launch/startup/tui-agent-startup-shell'
import {
  flattenTerminalQuickCommand,
  flattenTerminalQuickCommandForReportedShell,
  loadTerminalQuickCommands
} from './terminal-quick-commands'
import { searchTerminalQuickCommands } from './terminal-quick-command-search'
import type { TerminalQuickCommand } from './terminal-quick-command-types'

it.each<[string, NodeJS.Platform | undefined, string[], string]>([
  [
    'subshell with an if block',
    'darwin',
    ['(', '  value="hello"', '  if [ -n "$value" ]; then', '    echo "$value"', '  fi', ')'],
    '( value="hello"; if [ -n "$value" ]; then echo "$value"; fi; )'
  ],
  ['loop', 'linux', ['for f in a b', 'do', 'echo $f', 'done'], 'for f in a b; do echo $f; done'],
  ['function', 'linux', ['hi() {', 'echo hi', '}', 'hi'], 'hi() { echo hi; }; hi'],
  [
    'nested if in a POSIX else',
    'linux',
    ['if a; then', 'b', 'else', 'if c; then', 'd', 'fi', 'fi'],
    'if a; then b; else if c; then d; fi; fi'
  ],
  [
    'nested if in a fish else',
    'linux',
    ['if a', 'b', 'else', 'if c', 'd', 'end', 'end'],
    'if a; b; else; if c; d; end; end'
  ],
  [
    'nested if in a fish else, with a quoted then',
    'linux',
    ['if a', 'b', 'else', 'if c', "echo 'x; then'", 'end', 'end'],
    "if a; b; else; if c; echo 'x; then'; end; end"
  ],
  ['continuation', 'darwin', ['echo a \\', '  b\\', '  c', 'ls'], 'echo a   b  c; ls'],
  ['continuation ended by a blank line', 'darwin', ['echo a \\', '', 'ls'], 'echo a; ls'],
  ['escaped backslash', 'darwin', ['echo a\\\\', 'ls'], 'echo a\\\\; ls'],
  ['Windows path', 'win32', ['cd C:\\', 'dir'], 'cd C:\\; dir'],
  ['path on an unknown host', undefined, ['cd C:\\', 'dir'], 'cd C:\\; dir'],
  ['operators', undefined, ['a &&', 'b |', 'c ||', 'd &', 'e;', 'f'], 'a && b | c || d & e; f'],
  ['escaped operator', 'linux', ['find . -exec rm {} \\;', 'ls'], 'find . -exec rm {} \\;; ls'],
  [
    'escaped operator before a keyword',
    'linux',
    ['if a; then', 'echo \\; do', 'echo \\( {', 'echo \\; else', 'echo \\\\; {', 'ls', '}', 'fi'],
    'if a; then echo \\; do; echo \\( {; echo \\; else; echo \\\\; { ls; }; fi'
  ],
  ['comments', undefined, ['# first', 'echo a', '  # second', 'echo b'], 'echo a; echo b'],
  [
    'trailing comments',
    'darwin',
    ["cd app # don't skip", "# it's next", 'npm i;# deps \\', 'npm run dev'],
    'cd app; npm i; npm run dev'
  ],
  [
    'hashes that are not trailing comments',
    'linux',
    [
      'echo $# ${#x} $((16#ff)) a#b \\ #c',
      "echo 'a # b' \"$(echo \"c # d\")\" $'e\\' # f'",
      'x=`date # now`',
      "[[ '#tag' =~ (^|#)tag$ ]]",
      'echo view #123',
      'ls # list'
    ],
    "echo $# ${#x} $((16#ff)) a#b \\ #c; echo 'a # b' \"$(echo \"c # d\")\" $'e\\' # f'; x=`date # now`; [[ '#tag' =~ (^|#)tag$ ]]; echo view #123; ls"
  ],
  [
    'quote in a whole-line comment',
    'linux',
    ["#don't skip", "echo 'a # b'", 'ls'],
    "echo 'a # b'; ls"
  ],
  [
    'fish escaped quote before a hash',
    'linux',
    ["echo 'it\\'s # literal'", 'echo done'],
    "echo 'it\\'s # literal'; echo done"
  ],
  [
    'escaped space before a trailing comment',
    'linux',
    ["printf '[%s]' hello\\  # note", 'echo b'],
    "printf '[%s]' hello\\ ; echo b"
  ],
  ['PowerShell block comment', 'win32', ['<#', 'note', '#>', 'dir'], '<#; note; #>; dir'],
  [
    'heading inside quotes',
    'linux',
    ['claude "don\'t', '# Tests', 'skip"', '# note', 'ls'],
    'claude "don\'t; # Tests; skip"; ls'
  ],
  [
    'case pattern on the same line as in',
    'linux',
    ['case "$file" in *.js|*.ts)', 'out=$(build)', 'echo "$out"', ';;', 'esac'],
    'case "$file" in *.js|*.ts) out=$(build); echo "$out"; ;; esac'
  ],
  [
    'case header only in nested quoted text',
    'linux',
    ['case x in', 'x)', 'a=$(echo "$(echo "; case x in ")")', 'echo "$a"', ';;', 'esac'],
    'case x in x) a=$(echo "$(echo "; case x in ")"); echo "$a"; ;; esac'
  ],
  [
    'case block',
    'linux',
    ['case $x in', 'a|b)', 'y=$(c)', '(d)', ';;', "')')", 'h', ';;', '*) e ;;', 'esac', '(f)', 'g'],
    "case $x in a|b) y=$(c); (d); ;; ')') h; ;; *) e ;; esac; (f); g"
  ],
  [
    'array',
    'linux',
    ['a=(', '"one)"', '$(two)', ')', 'b=(c d)', 'ls'],
    'a=( "one)" $(two) ); b=(c d); ls'
  ],
  [
    'array with parentheses that are not its own',
    'linux',
    ['a=(', '${v//)/}', '${v//(/}', '$(', 'one', 'two', ')', ')', 'ls'],
    'a=( ${v//)/} ${v//(/} $( one; two; ) ); ls'
  ],
  [
    'function with its brace on the next line',
    'linux',
    ['hi()', '{', 'echo hi', '}', 'hi'],
    'hi() { echo hi; }; hi'
  ],
  [
    'function with a subshell body',
    'linux',
    ['hi()', '(', 'echo hi', ')', 'hi'],
    'hi() ( echo hi; ); hi'
  ],
  [
    'function keyword',
    'linux',
    ['function f', '{', 'b', '}', 'function g', '(', 'c', ')'],
    'function f { b; }; function g; ( c; )'
  ],
  [
    'blocks opened after a keyword or a function name',
    'linux',
    [
      'function f {',
      'if ! {',
      'a',
      '}; then (',
      'b',
      ')',
      'fi',
      '}',
      'while',
      'f',
      'do',
      'c',
      'done'
    ],
    'function f { if ! { a; }; then ( b; ); fi; }; while f; do c; done'
  ],
  [
    'case block inside a substitution',
    'linux',
    ['x=$(case a in', 'a)', 'b', ';;', 'esac)', 'case a in a) c;; esac; echo come in', 'ls'],
    'x=$(case a in a) b; ;; esac); case a in a) c;; esac; echo come in; ls'
  ],
  // Why: a semicolon right after `<(` or `>(` is a bash syntax error, so the script stops there.
  [
    'input and output process substitutions',
    'linux',
    ['cat <(', '  echo api', '  echo web', ') > >(', '  sort', ')'],
    'cat <( echo api; echo web; ) > >( sort; )'
  ],
  [
    'array elements that run several commands',
    'linux',
    ['a=(', "$'\\'('", '`b', 'c`', '$(case a in', 'a)', 'd', 'e', ';;', 'esac)', ')', 'ls'],
    "a=( $'\\'(' `b; c` $(case a in a) d; e; ;; esac) ); ls"
  ],
  [
    'one-line case blocks in array elements',
    'linux',
    ['a=(', '$(', 'case a in a) b;; esac', 'c', ')', '`case a in a) d;; esac`', ')', 'ls'],
    'a=( $( case a in a) b;; esac; c; ) `case a in a) d;; esac` ); ls'
  ],
  [
    'case pattern named end',
    'linux',
    ['case $x in', 'start)', 'a', ';;', 'end)', 'b', ';;', 'esac', 'ls'],
    'case $x in start) a; ;; end) b; ;; esac; ls'
  ],
  // Why: bash rejects a semicolon after an opening backtick, then runs the later lines with an empty value.
  [
    'backticks that open, close or are text at a line end',
    'linux',
    ['x=`', 'a', 'b`', 'echo "`', 'c', '`"', 'echo \\`', "echo '`'", 'y=`d`', 'ls'],
    'x=` a; b`; echo "` c; `"; echo \\`; echo \'`\'; y=`d`; ls'
  ],
  [
    '`in` on the line after `for` or `case`',
    'linux',
    [
      'for f',
      'in a b',
      'do',
      'case $f',
      'in',
      'a)',
      'c',
      ';;',
      'esac',
      'done',
      'echo for x',
      'in y'
    ],
    'for f in a b; do case $f in a) c; ;; esac; done; echo for x; in y'
  ],
  [
    'case block as a condition in an array element',
    'linux',
    ['a=(', '$(', 'if ! case x in x) b;; esac; then', 'c', 'd', 'fi', ')', ')', 'ls'],
    'a=( $( if ! case x in x) b;; esac; then c; d; fi; ) ); ls'
  ],
  [
    'empty array before a subshell',
    'linux',
    ['a=()', '(b)', 'c+=()', '{ d; }'],
    'a=(); (b); c+=(); { d; }'
  ],
  [
    'arithmetic with grouping and a substitution',
    'linux',
    [
      '((',
      'x = 1',
      '+ 2',
      '))',
      'echo $((',
      '(',
      'x',
      '+ 1',
      ')',
      '* $(',
      'a',
      'b',
      ')',
      '))',
      'ls'
    ],
    '(( x = 1 + 2 )); echo $(( ( x + 1 ) * $( a; b; ) )); ls'
  ],
  [
    'nested subshells that only start like arithmetic',
    'linux',
    [
      '((',
      'a',
      ')',
      'b',
      ')',
      'echo $((a',
      'b',
      ')',
      'c',
      ')',
      'cat <((a',
      'b))',
      '((',
      'case x in x) a;;',
      'esac',
      'b',
      '))'
    ],
    '(( a; ); b; ); echo $((a; b; ); c; ); cat <((a; b)); (( case x in x) a;; esac; b; ))'
  ],
  [
    // dash runs these as commands; joined with a space, the first would delete the second line's files.
    'nested subshells closed like arithmetic',
    'linux',
    [
      '((rm a',
      'rm b))',
      '((cp $a $b',
      '/bin/rm "$c"))',
      '(( x = y[1]',
      '- $( (a b) ) * (z)',
      '/5/2 ))',
      '(( x = "$(printf %s "4 ")"',
      '+ 1 ))'
    ],
    '((rm a; rm b)); ((cp $a $b; /bin/rm "$c")); (( x = y[1] - $( (a b) ) * (z) /5/2 )); (( x = "$(printf %s "4 ")" + 1 ))'
  ],
  [
    'PowerShell method call before an expression',
    'win32',
    ['[Console]::Clear()', '(Get-Date).Year', '{ls}.Invoke()', '(a)'],
    '[Console]::Clear(); (Get-Date).Year; {ls}.Invoke(); (a)'
  ],
  [
    'call that looks like a function header in an open string',
    'linux',
    ['python3 -c "a=1', 'print()', '(b, c) = (1, 2)"', 'ls'],
    'python3 -c "a=1; print(); (b, c) = (1, 2)"; ls'
  ],
  ['array text in an open string', 'linux', ['echo " a=(', 'b"', 'ls'], 'echo " a=(; b"; ls'],
  [
    'fish blocks',
    'linux',
    ['switch x', 'case x in', 'b', 'end', 'function f', '{ c }', 'end', 'echo x=(', 'd', 'e', ')'],
    'switch x; case x in; b; end; function f; { c }; end; echo x=(; d; e; )'
  ],
  [
    'words that only look like syntax',
    'linux',
    ['echo then', 'echo {', 'echo then case x in', 'ls'],
    'echo then; echo {; echo then case x in; ls'
  ]
])('joins a saved script: %s', (_name, hostPlatform, lines, expected) => {
  const { command } = flattenTerminalQuickCommand(
    { id: 'id', label: 'Label', command: lines.join('\r\n'), appendEnter: true },
    hostPlatform
  )
  expect(command).toBe(expected)
})

it.each<[string, string[], string]>([
  [
    'heading inside quotes',
    ['claude "don\'t', '# Tests', 'skip"', '# note', 'ls'],
    'claude "don\'t\n# Tests\nskip"; ls'
  ],
  [
    'call that looks like a function header in an open string',
    ['python3 -c "a=1', 'print()', '(b, c) = (1, 2)"', 'ls'],
    'python3 -c "a=1\nprint()\n(b, c) = (1, 2)"; ls'
  ],
  ['array text in an open string', ['echo " a=(', 'b"', 'ls'], 'echo " a=(\nb"; ls'],
  [
    'JSON body in quotes',
    ['curl localhost \\', "  -d '{", '    "name": "Ann",', '', '    "age": 3', "  }'", 'ls'],
    'curl localhost   -d \'{\n    "name": "Ann",\n\n    "age": 3\n  }\'; ls'
  ],
  [
    'quote inside a substitution inside quotes',
    ["printf '%s' \"$(echo '\"')\"", 'echo "done"'],
    'printf \'%s\' "$(echo \'"\')"; echo "done"'
  ],
  [
    'apostrophes in quoted defaults',
    ['echo "${x:-it\'s}"', 'echo "${y:-it\'s}"'],
    'echo "${x:-it\'s}"; echo "${y:-it\'s}"'
  ],
  [
    'default text of a variable',
    ["printf '[%s]' \"${missing:-first", 'second}"', 'ls'],
    'printf \'[%s]\' "${missing:-first\nsecond}"; ls'
  ],
  [
    'escaped backslash before a closing quote',
    ["printf '%s' 'first", "second' '\\\\'", 'ls'],
    "printf '%s' 'first\nsecond' '\\\\'; ls"
  ],
  [
    'backslash at a line end in single quotes',
    ["sed '1i\\", "header' file", 'ls'],
    "sed '1i\\\nheader' file; ls"
  ],
  [
    'line continuations in double quotes and outside quotes',
    ['echo "a \\', 'b" \\', 'c', 'ls'],
    'echo "a b" c; ls'
  ],
  [
    'line continuation after an apostrophe in double quotes',
    ['echo "it\'s \\', 'b"', 'ls'],
    'echo "it\'s b"; ls'
  ]
])('keeps the line breaks of quoted text for a bracketed paste: %s', (_name, lines, expected) => {
  const { command } = flattenTerminalQuickCommand(
    { id: 'id', label: 'Label', command: lines.join('\r\n'), appendEnter: true },
    'linux',
    undefined,
    true
  )
  expect(command).toBe(expected)
})

it.each<[string, AgentStartupShell | undefined, string[], string]>([
  [
    'PowerShell trailing comments and backslash before closing quote',
    'powershell',
    [
      'cd "C:\\"',
      'echo "a # b"',
      'cd "C:\\" # go to root',
      '# whole-line note',
      'cd C:\\ # unquoted path',
      'npm i;# deps',
      'npm test # run suite'
    ],
    'cd "C:\\"; echo "a # b"; cd "C:\\"; cd C:\\; npm i; npm test'
  ],
  [
    'PowerShell comments adjacent to braces, parens, pipes and quotes',
    'powershell',
    [
      'if ($true){# enter branch',
      '  echo ok',
      '}# after block',
      'echo (1+2)# sum',
      'echo a|# pipe',
      '  Write-Output',
      'echo "a"# after double',
      "echo 'b'# after single",
      'echo a`{# escaped brace',
      'echo a`)# escaped paren',
      'echo `"# escaped quote',
      'dir'
    ],
    'if ($true){ echo ok; }; echo (1+2); echo a| Write-Output; echo "a"; echo \'b\'; echo a`{# escaped brace; echo a`)# escaped paren; echo `"# escaped quote; dir'
  ],
  [
    'PowerShell backtick escapes, doubled quotes and non-comment hashes',
    'powershell',
    [
      'echo "say `"a # b`"" # note',
      'echo "ends with ``" # note',
      'echo "a"" # b" # note',
      "echo 'it''s # literal' # note",
      'echo "a`n# b" # note',
      'echo "x $(echo "a # b")" # note',
      'echo a `# literal # note',
      'echo a` # kept',
      'echo a`  # note',
      'echo $# ${#x} a#b',
      'echo view #123',
      'dir # list'
    ],
    'echo "say `"a # b`""; echo "ends with ``"; echo "a"" # b"; echo \'it\'\'s # literal\'; echo "a`n# b"; echo "x $(echo "a # b")"; echo a `# literal; echo a` # kept; echo a` ; echo $# ${#x} a#b; echo view #123; dir'
  ],
  [
    'PowerShell block comments with quotes and trailing comments',
    'powershell',
    [
      '<#',
      "don't # break",
      '#>',
      'echo a <# "inline" #> b # trailing',
      'echo a<#notblock # trailing',
      'echo "a"<# # c #> b',
      'dir'
    ],
    '<#; don\'t # break; #>; echo a <# "inline" #> b; echo a<#notblock; echo "a"<# # c #> b; dir'
  ],
  [
    'PowerShell multi-line string with backtick-escaped quote and heading line',
    'powershell',
    ['claude "say `"hi', '# Tests', 'bye`""', '# note', 'dir'],
    'claude "say `"hi; # Tests; bye`""; dir'
  ],
  [
    'PowerShell backtick line continuations, but not an escaped backtick at a line end',
    'powershell',
    [
      'docker run `',
      '\t-p 80:80 `',
      '  nginx',
      'echo ``',
      'echo a ``',
      'cmd /c echo --% keep `',
      'dir'
    ],
    'docker run -p 80:80 nginx; echo ``; echo a ``; cmd /c echo --% keep `; dir'
  ],
  [
    'PowerShell literal backtick after a continued `--%`',
    'powershell',
    ['cmd /c echo `', '--% keep `', 'dir'],
    'cmd /c echo --% keep `; dir'
  ],
  [
    'PowerShell backticks at a line end inside quotes, which are text',
    'powershell',
    ["echo 'keep `", "  literal' `", '  next', 'echo "a `', 'b"', "echo 'user@'"],
    "echo 'keep `; literal' next; echo \"a `; b\"; echo 'user@'"
  ],
  [
    'PowerShell curly quotes and text after `--%`',
    'powershell',
    [
      'git commit -m “fix # 3” # note',
      'echo ‘a # b’# note',
      'echo “it’s # c" # note',
      'icacls . --% /x # y'
    ],
    'git commit -m “fix # 3”; echo ‘a # b’; echo “it’s # c"; icacls . --% /x # y'
  ],
  [
    'PowerShell `#` that a quote, `$(...)` or `${...}` keeps inside its argument',
    'powershell',
    [
      'echo a"b"# c',
      'echo --x="a"# c',
      'echo a$("b")# c',
      'echo ${x}# c',
      'echo "it""s"# note',
      'dir'
    ],
    'echo a"b"# c; echo --x="a"# c; echo a$("b")# c; echo ${x}# c; echo "it""s"; dir'
  ],
  [
    'Git Bash or WSL on Windows uses POSIX quoting and comment rules',
    'posix',
    [
      'echo a # note',
      'echo "say \\"hi # there\\"" # comment',
      'x=`date # now`',
      "echo 'it\\'s # literal'",
      'echo done'
    ],
    'echo a; echo "say \\"hi # there\\""; x=`date # now`; echo \'it\\\'s # literal\'; echo done'
  ],
  [
    'cmd.exe caret line continuations, but not an escaped or quoted caret at a line end',
    'cmd',
    [
      'docker run -d ^',
      '  -p 8080:80 ^',
      '\tnginx',
      'echo a^',
      'b',
      'echo ^^',
      'echo "a ^',
      'echo ^"c ^',
      'd^"',
      '# note ^',
      'echo kept ^',
      '# tail'
    ],
    'docker run -d  -p 8080:80  nginx& echo ab& echo ^^& echo "a ^& echo ^"c d^"& echo kept ^'
  ],
  [
    'cmd.exe on Windows keeps trailing `#` text intact and separates commands with `&`',
    'cmd',
    ['echo a # b', 'dir'],
    'echo a # b& dir'
  ],
  [
    'cmd.exe drops comment-only lines without rewriting inline comments',
    'cmd',
    [
      'rem install deps',
      '@REM check version',
      ':: build',
      'rem note ^',
      'echo one & rem inline note',
      'echo two && :: inline colon',
      'echo "a & rem b"',
      'echo a ^& rem b',
      'remove_file'
    ],
    'echo one & rem inline note& echo two && :: inline colon& echo "a & rem b"& echo a ^& rem b& remove_file'
  ],
  [
    'cmd.exe treats `&` and `|` as operators using `^` escapes, not `;` or `\\`',
    'cmd',
    [
      'set NODE_ENV=test',
      'echo a;',
      'echo C:\\&',
      'echo after-bs',
      'echo a ^&',
      'echo after-esc',
      'echo kept ^',
      '# comment',
      'echo after-caret',
      'echo hello (',
      'echo (a) else (',
      'echo after-paren'
    ],
    'set NODE_ENV=test& echo a;& echo C:\\& echo after-bs& echo a ^&& echo after-esc& echo kept ^ & echo after-caret& echo hello (echo (a) else (echo after-paren'
  ],
  [
    'cmd.exe joins parenthesized if/else and for blocks and isolates compound statements before later commands',
    'cmd',
    [
      'if exist package.json (',
      '  rem run checks',
      '  npm ci',
      '  npm test',
      ') else (',
      '  echo missing',
      ')',
      'for %i in (a b) do (',
      '  echo %i',
      ')',
      'for /f "tokens=1" %i in ("hello world") do (',
      '  echo %i',
      ')',
      'if not exist build mkdir build',
      'if exist C:\\Windows echo (hi)',
      'echo done'
    ],
    '(if exist package.json (npm ci& npm test) else (echo missing))& (for %i in (a b) do (echo %i))& (for /f "tokens=1" %i in ("hello world") do (echo %i))& (if not exist build mkdir build)& (if exist C:\\Windows echo (hi))& echo done'
  ],
  [
    'cmd.exe handles else-if chains, comment-only blocks, ||/if rem bodies, and nested if/else before sibling lines',
    'cmd',
    [
      'if exist a (',
      '  echo a',
      ') else if exist b (',
      '  echo b',
      ') else (',
      '  echo c',
      ')',
      'if not exist foo (',
      '  rem nothing',
      ')',
      'npm test || rem ignore',
      'if exist foo rem skip',
      'if exist C:\\Windows (',
      '  if exist C:\\NoSuch (',
      '    echo 2',
      '  ) else echo 3',
      '  echo 4',
      ')',
      'echo done'
    ],
    '(if exist a (echo a) else if exist b (echo b) else (echo c))& (if not exist foo ())& npm test || rem ignore& (if exist foo rem skip)& (if exist C:\\Windows (if exist C:\\NoSuch (echo 2) else echo 3& echo 4))& echo done'
  ],
  [
    'cmd.exe leaves parenthesized rem intact, wraps chained && if/for, and pops spaced closing parens',
    'cmd',
    [
      'if exist foo (echo a & rem note) else (echo b)',
      'if exist a (if exist b rem skip)',
      'cd build && if not exist logs mkdir logs',
      'cd apps && for /d %d in (*) do echo %d',
      'if exist C:\\Windows (',
      '  if exist C:\\Windows\\System32 (',
      '    echo nested',
      '  ) )',
      'echo done'
    ],
    '(if exist foo (echo a & rem note) else (echo b))& (if exist a (if exist b rem skip))& (cd build && if not exist logs mkdir logs)& (cd apps && for /d %d in (*) do echo %d)& (if exist C:\\Windows (if exist C:\\Windows\\System32 (echo nested)))& echo done'
  ],
  [
    'cmd.exe wraps a block when its closing parenthesis shares a command line',
    'cmd',
    ['if exist foo (', 'echo a', 'echo b)', 'echo done'],
    '(if exist foo (echo a& echo b))& echo done'
  ],
  [
    'cmd.exe keeps an else branch together when a closing parenthesis starts its line',
    'cmd',
    ['if exist foo (', 'echo a', ')', 'else (', 'echo b', ')', 'echo done'],
    '(if exist foo (echo a) else (echo b))& echo done'
  ],
  [
    'cmd.exe wraps blocks whose opener already contains a command',
    'cmd',
    ['if exist foo ( echo a', 'echo b', ')', 'echo done'],
    '(if exist foo ( echo a& echo b))& echo done'
  ],
  [
    'cmd.exe wraps chained if and for headers without parsing their conditions',
    'cmd',
    [
      'if exist a if exist b (',
      'echo c',
      ')',
      'for %i in (a b) do if exist %i (',
      'echo d',
      ')',
      'echo done'
    ],
    '(if exist a if exist b (echo c))& (for %i in (a b) do if exist %i (echo d))& echo done'
  ]
])('joins a Windows saved script: %s', (_name, shellFamily, lines, expected) => {
  const { command } = flattenTerminalQuickCommand(
    { id: 'id', label: 'Label', command: lines.join('\r\n'), appendEnter: true },
    'win32',
    shellFamily
  )
  expect(command).toBe(expected)
})

it('keeps the lines of a script with a here-document, and the text in it', () => {
  const run = (keepLineBreaks: boolean, hostPlatform: NodeJS.Platform = 'darwin') =>
    flattenTerminalQuickCommand(
      {
        id: 'id',
        label: 'Label',
        command: "cat > a.sh <<-'END'; cat <<B # two\n\t# it's kept\n\tEND\nb\nB\nsh a.sh # run it",
        appendEnter: true
      },
      hostPlatform,
      'posix',
      keepLineBreaks
    ).command
  const script = "cat > a.sh <<-'END'; cat <<B \n\t# it's kept\n\tEND\nb\nB\nsh a.sh "
  expect(run(true)).toBe(script)
  expect(run(true, 'win32')).toBe(script)
  // Without a bracketed paste, some shells would run the text line by line.
  expect(run(false)).toBe("cat > a.sh <<-'END'; cat <<B; END; b; B; sh a.sh")
})

it.each([
  ['a second one on a continued line', 'cat <<A \\\n  <<B\na\nA\n# text\nB'],
  ['an escaped line break above its end word', 'cat <<A\na\\\nA\n# text\nA'],
  ['an end word with quotes inside', "cat <<A'B'\nA\n# text\nAB"],
  ['an empty end word', "cat <<''\n# text\n\nls"],
  ['a subshell in a substitution', 'echo $( (cat <<A\n# text\nA\n) )']
])('keeps `#` text in a here-document with %s', (_name, command) => {
  const quickCommand = { id: 'id', label: 'Label', command, appendEnter: true }
  expect(flattenTerminalQuickCommand(quickCommand, 'darwin', undefined, true).command).toBe(command)
})

it('joins a script that has `<<` only in a comment or in arithmetic', () => {
  const command = '# <<true\nread -r n\ntrue\necho $((1 << n))\nn'
  const quickCommand = { id: 'id', label: 'Label', command, appendEnter: true }
  expect(flattenTerminalQuickCommand(quickCommand, 'darwin', undefined, true).command).toBe(
    'read -r n; true; echo $((1 << n)); n'
  )
})

it('strips a trailing `#` comment only when the shell supports `#` comments', () => {
  const run = (hostPlatform: NodeJS.Platform | undefined, shellFamily?: AgentStartupShell) =>
    flattenTerminalQuickCommand(
      { id: 'id', label: 'Label', command: 'echo a # b\ndir', appendEnter: true },
      hostPlatform,
      shellFamily
    ).command
  expect(run(undefined)).toBe('echo a # b; dir')
  expect(run('win32')).toBe('echo a # b; dir')
  expect(run('win32', 'cmd')).toBe('echo a # b& dir')
  expect(run('win32', 'powershell')).toBe('echo a; dir')
  expect(run('win32', 'posix')).toBe('echo a; dir')
  expect(run('linux')).toBe('echo a; dir')
})

it('keeps text that the Windows shell and WSL read differently when a paired host reports only its default shell', () => {
  const run = (shellFamily: AgentStartupShell, lines: string[]) =>
    flattenTerminalQuickCommandForReportedShell(
      { id: 'id', label: 'Label', command: lines.join('\n'), appendEnter: true },
      'win32',
      shellFamily
    ).command
  expect(run('powershell', ['npm ci # i', 'npm test'])).toBe('npm ci; npm test')
  expect(run('powershell', ['grep "\\"" f', 'echo "a # b"', 'echo done'])).toBe(
    'grep "\\"" f; echo "a # b"; echo done'
  )
  expect(run('posix', ['cd "C:\\src\\"', 'git commit -m "fix # 3"', 'git push'])).toBe(
    'cd "C:\\src\\"; git commit -m "fix # 3"; git push'
  )
  expect(run('cmd', ['git reset --soft HEAD^', 'git status'])).toBe(
    'git reset --soft HEAD^; git status'
  )
})

it('keeps a command whose agent this version lacks until a version has it again', () => {
  const claude = {
    id: 'a',
    label: 'Review',
    action: 'agent-prompt',
    agent: 'claude',
    prompt: 'Review this',
    scope: { type: 'global' }
  }
  const unknown = { ...claude, id: 'b', agent: 'agent-this-version-lacks' }

  expect(loadTerminalQuickCommands({ terminalQuickCommands: [unknown, claude] })).toEqual({
    terminalQuickCommands: [claude],
    terminalQuickCommandsUnavailable: [unknown]
  })
  const known = { ...unknown, agent: 'codex' }
  expect(
    loadTerminalQuickCommands({
      terminalQuickCommands: [claude],
      terminalQuickCommandsUnavailable: [known]
    })
  ).toEqual({ terminalQuickCommands: [claude, known] })
})

it('matches a composed query against a decomposed macOS path in a quick command body', () => {
  const commands: TerminalQuickCommand[] = [
    { id: 'logs', label: 'Watch', command: 'tail -f ./ロク\u3099/app.log', appendEnter: true },
    { id: 'test', label: 'Test', command: 'npm test', appendEnter: true }
  ]

  expect(searchTerminalQuickCommands(commands, 'ログ').map((c) => c.id)).toEqual(['logs'])
  const named = { id: 'n', label: 'ロク\u3099', command: 'echo', appendEnter: true }
  expect(searchTerminalQuickCommands([named], 'ログ').map((c) => c.id)).toEqual(['n'])
})

it('folds Turkish I, typographic apostrophes, and final sigma in quick command searches', () => {
  const commands: TerminalQuickCommand[] = [
    { id: 'istanbul', label: 'İstanbul deploy', command: 'echo deploy', appendEnter: true },
    { id: 'isik', label: 'Işık build', command: 'echo isik', appendEnter: true },
    { id: 'alex', label: 'Alex’s build', command: 'npm run build', appendEnter: true },
    { id: 'odysseus', label: 'Οδυσσεύς build', command: 'echo odysseus', appendEnter: true }
  ]

  expect(searchTerminalQuickCommands(commands, 'istanbul').map((c) => c.id)).toEqual(['istanbul'])
  expect(searchTerminalQuickCommands(commands, 'işik').map((c) => c.id)).toEqual(['isik'])
  expect(searchTerminalQuickCommands(commands, "alex's").map((c) => c.id)).toEqual(['alex'])
  expect(searchTerminalQuickCommands(commands, 'οδυσσεύσ').map((c) => c.id)).toEqual(['odysseus'])
})
