import { describe, expect, it } from 'vitest'
import { formatShellRunForChat, runnableShellBlockCommand } from './runnable-shell-block'

describe('runnable shell block', () => {
  it('runs a block labeled as a POSIX shell, without its trailing line break', () => {
    expect(runnableShellBlockCommand('bash', 'git status\n')).toBe('git status')
    expect(runnableShellBlockCommand('ZSH', 'ls -la')).toBe('ls -la')
    expect(runnableShellBlockCommand('sh', 'echo one\necho two\n')).toBe('echo one\necho two')
    expect(runnableShellBlockCommand('shell', 'pwd')).toBe('pwd')
  })

  it('offers nothing for an unlabeled, other-language, session or empty block', () => {
    expect(runnableShellBlockCommand(undefined, 'git status')).toBeNull()
    expect(runnableShellBlockCommand('python', 'print(1)')).toBeNull()
    // A session block mixes prompts and output; running it would run the output too.
    expect(runnableShellBlockCommand('console', '$ ls\nsrc')).toBeNull()
    expect(runnableShellBlockCommand('bash', '  \n')).toBeNull()
  })

  it('refuses a block whose visible text is not what would run', () => {
    // Zero-width space and a bidi override hide text from the reader.
    expect(runnableShellBlockCommand('bash', 'rm -rf ./build​')).toBeNull()
    expect(runnableShellBlockCommand('bash', 'echo ‮safe')).toBeNull()
    // Control bytes edit or submit the shell line: ESC, Ctrl-U, a bare carriage return.
    expect(runnableShellBlockCommand('bash', 'echo hi\x1b[2K')).toBeNull()
    expect(runnableShellBlockCommand('bash', 'echo safe\x15rm -rf ~')).toBeNull()
    expect(runnableShellBlockCommand('bash', 'echo safe\rrm -rf ~')).toBeNull()
  })

  it('keeps tabs and CRLF line breaks as a reader sees them', () => {
    expect(runnableShellBlockCommand('bash', 'if true; then\r\n\techo ok\r\nfi\r\n')).toBe(
      'if true; then\n\techo ok\nfi'
    )
  })

  it('writes a run for the chat with its exit code, fenced past any backticks in the output', () => {
    expect(formatShellRunForChat('npm test', { output: 'ok', exitCode: 0, truncated: false })).toBe(
      '```console\n$ npm test\nok\n```\nExit code: 0'
    )
    const fenced = formatShellRunForChat('cat README.md', {
      output: '```ts\nconst a = 1\n```',
      exitCode: 1,
      truncated: true
    })
    expect(fenced.startsWith('````console\n$ cat README.md\n```ts')).toBe(true)
    expect(fenced.endsWith('```\n````\nExit code: 1 (output truncated to its last lines)')).toBe(
      true
    )
    expect(formatShellRunForChat('true', { output: '', exitCode: null, truncated: false })).toBe(
      '```console\n$ true\n```\nExit code: unknown'
    )
  })
})
