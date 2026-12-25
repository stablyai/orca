import { describe, expect, it } from 'vitest'
import { ORCA_CLI_SHELL_LAUNCHER, orcaCliDisplayToolInput } from './orca-cli-display-command'

const launcher = ORCA_CLI_SHELL_LAUNCHER

describe('orcaCliDisplayToolInput', () => {
  it.each([
    ['input start', `${launcher} bot item list`, 'orca bot item list'],
    [
      'chain',
      `cd ~/home; ${launcher} a && ${launcher} b\nif ${launcher} c; then { ${launcher} d; }; fi`,
      'cd ~/home; orca a && orca b\nif orca c; then { orca d; }; fi'
    ],
    [
      'env assignment and timeout',
      `FOO=1 ${launcher} a; timeout 30 ${launcher} b`,
      'FOO=1 orca a; timeout 30 orca b'
    ],
    ['quoted env assignment', `FOO="a b" BAR='c' ${launcher} a`, `FOO="a b" BAR='c' orca a`],
    ['launcher in an assignment value', `FOO="${launcher}" ls`, `FOO="${launcher}" ls`],
    ['escaped separator', `echo \\; ${launcher} bot`, `echo \\; ${launcher} bot`],
    [
      'line continuation inside a quoted argument',
      `echo "first\\\n; ${launcher} bot"`,
      `echo "first\\\n; ${launcher} bot"`
    ],
    [
      'absolute launcher path',
      `/Applications/Orca.app/Contents/Resources/bin/orca bot list; (/d/cli/bin/orca-dev a)`,
      'orca bot list; (orca a)'
    ],
    [
      'other paths',
      '/x/orca-backup a; /x/orca/run b; ./bin/orca c; ls /x/bin/orca; "/x/orca" d',
      '/x/orca-backup a; /x/orca/run b; ./bin/orca c; ls /x/bin/orca; "/x/orca" d'
    ],
    [
      'launcher that only starts the program word',
      `${launcher}-helper a; ${launcher}/bin/x b; ${launcher}$X c`,
      `${launcher}-helper a; ${launcher}/bin/x b; ${launcher}$X c`
    ],
    [
      'launcher ended by a redirect, subshell or line continuation',
      `${launcher}>out; (${launcher}); ${launcher}\\\n  bot`,
      'orca>out; (orca); orca\\\n  bot'
    ],
    ['grep pattern', `rg -F '${launcher}' src`, `rg -F '${launcher}' src`],
    ['quoted argument', `echo "x; ${launcher} y"`, `echo "x; ${launcher} y"`],
    ['unclosed quote', `echo 'a; ${launcher} b`, `echo 'a; ${launcher} b`]
  ])('%s', (_case, input, expected) => {
    expect(orcaCliDisplayToolInput('Bash', input, true)).toBe(expected)
  })

  it('rewrites only for shell tools', () => {
    expect(orcaCliDisplayToolInput('Grep', `${launcher} bot`)).toBe(`${launcher} bot`)
    expect(orcaCliDisplayToolInput('exec_command', `${launcher} bot`)).toBe('orca bot')
  })
})
