import { describe, expect, it } from 'vitest'
import { codeBlockRunHostCommand } from './code-block-terminal-run-request'

const MARK = '__orca_run_0123456789abcdef0123456789abcdef'

describe('codeBlockRunHostCommand', () => {
  it('runs only what the chat would offer Play on, and only in a POSIX shell', () => {
    expect(
      codeBlockRunHostCommand({ script: 'echo hi', shell: 'bash' }, 'posix', MARK).command
    ).toContain(MARK)
    expect(() =>
      codeBlockRunHostCommand({ script: 'echo hi', shell: 'bash' }, 'powershell', MARK)
    ).toThrow('code_block_run_shell_unsupported')
    expect(() => codeBlockRunHostCommand({ script: 'echo hi', shell: 'sh' }, 'cmd', MARK)).toThrow(
      'code_block_run_shell_unsupported'
    )
    for (const script of ['echo a​; rm -rf ~', `echo a${' '.repeat(40)}; rm x`, '  echo hi\n']) {
      expect(() => codeBlockRunHostCommand({ script, shell: 'zsh' }, 'posix', MARK)).toThrow(
        'code_block_run_refused'
      )
    }
  })
})
