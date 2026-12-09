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
    ['grep pattern', `rg -F '${launcher}' src`, `rg -F '${launcher}' src`],
    ['quoted argument', `echo "x; ${launcher} y"`, `echo "x; ${launcher} y"`],
    ['unclosed quote', `echo 'a; ${launcher} b`, `echo 'a; ${launcher} b`],
    ['suffix glued to launcher', `${launcher}-extra arg`, `${launcher}-extra arg`],
    ['redirection after launcher', `${launcher}>out.txt`, 'orca>out.txt'],
    ['comment after separator', `echo ok #; ${launcher} bot`, `echo ok #; ${launcher} bot`],
    ['apostrophe in comment before launcher', `# don't\n${launcher} bot`, `# don't\norca bot`],
    ['mid-word hash is not a comment', `echo foo#bar; ${launcher} bot`, 'echo foo#bar; orca bot'],
    [
      'heredoc body is not rewritten',
      `cat <<EOF\n${launcher} bot\nEOF\n${launcher} real`,
      `cat <<EOF\n${launcher} bot\nEOF\norca real`
    ],
    [
      'quoted and tab-stripped heredoc',
      `cat <<-'EOF'\n\t${launcher} bot\n\tEOF\n${launcher} real`,
      `cat <<-'EOF'\n\t${launcher} bot\n\tEOF\norca real`
    ],
    [
      'here-string does not swallow next line',
      `cat <<< '${launcher}'\n${launcher} real`,
      `cat <<< '${launcher}'\norca real`
    ],
    [
      'non-ASCII whitespace does not hang scanner',
      `echo \u00a0 ${launcher}; echo \u3000; ${launcher} ok`,
      `echo \u00a0 ${launcher}; echo \u3000; orca ok`
    ],
    [
      'arithmetic left-shift is not treated as heredoc',
      `echo $((1 << 2))\n${launcher} real`,
      'echo $((1 << 2))\norca real'
    ],
    [
      'arithmetic command left-shift is not treated as heredoc',
      `(( x = 1 << 2 ))\n${launcher} real`,
      '(( x = 1 << 2 ))\norca real'
    ],
    [
      'nested subshells still rewrite',
      `((${launcher} a); ${launcher} b)\n${launcher} real`,
      '((orca a); orca b)\norca real'
    ]
  ])('%s', (_case, input, expected) => {
    expect(orcaCliDisplayToolInput('Bash', input)).toBe(expected)
  })

  it('rewrites only for shell tools', () => {
    expect(orcaCliDisplayToolInput('Grep', `${launcher} bot`)).toBe(`${launcher} bot`)
    expect(orcaCliDisplayToolInput('exec_command', `${launcher} bot`)).toBe('orca bot')
  })
})
